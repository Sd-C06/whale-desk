# Resolve node.exe as well as pnpm so package scripts also run with Desktop's Node.
$ErrorActionPreference = 'Stop'
$install = $env:DSH_DESKTOP_INSTALL
if (-not $install) {
    $candidates = @(
        'D:\Agent\DSH Desktop',
        (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness'),
        (Join-Path $env:LOCALAPPDATA 'Programs\DSH Desktop'),
        (Join-Path $env:LOCALAPPDATA 'DeepSeek Harness'),
        (Join-Path $env:ProgramFiles 'DeepSeek Harness'),
        (Join-Path $env:ProgramFiles 'DSH Desktop')
    )
    foreach ($regPath in @(
        'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\Software\Microsoft\Windows\CurrentVersion\Uninstall\*',
        'HKLM:\Software\WOW6432Node\Microsoft\Windows\CurrentVersion\Uninstall\*'
    )) {
        try {
            $hits = Get-ItemProperty -Path $regPath -ErrorAction SilentlyContinue |
                Where-Object { $_.DisplayName -match 'DeepSeek Harness|DSH Desktop' }
            foreach ($h in $hits) {
                if ($h.InstallLocation) { $candidates += $h.InstallLocation }
                elseif ($h.DisplayIcon) {
                    $iconPath = ($h.DisplayIcon -split ',')[0].Trim('"')
                    if ($iconPath) { $candidates += (Split-Path -Parent $iconPath) }
                }
            }
        } catch {}
    }
    foreach ($cand in ($candidates | Where-Object { $_ } | Select-Object -Unique)) {
        $probe = Join-Path $cand 'resources\runtime\primary-runtime\dependencies\node\bin\node.exe'
        if (Test-Path -LiteralPath $probe -PathType Leaf) {
            $install = $cand
            break
        }
    }
}
if (-not $install) {
    throw 'DSH Desktop installation not found. Set DSH_DESKTOP_INSTALL to the folder containing "DeepSeek Harness.exe".'
}
$deps = Join-Path $install 'resources\runtime\primary-runtime\dependencies'
$bin = Join-Path $deps 'node\bin'
$node = Join-Path $bin 'node.exe'
$pnpm = Join-Path $deps 'pnpm\bin\pnpm.cjs'
if (-not (Test-Path -LiteralPath $node -PathType Leaf) -or -not (Test-Path -LiteralPath $pnpm -PathType Leaf)) {
    throw "Desktop Node/pnpm not found under $install. Set DSH_DESKTOP_INSTALL to the DSH Desktop installation directory."
}
$previousPath = $env:PATH
$previousExt = $env:PATHEXT
Push-Location (Join-Path $PSScriptRoot '..')
try {
    if (-not $env:PATHEXT) { $env:PATHEXT = '.COM;.EXE;.BAT;.CMD' }
    $env:PATH = "$bin;$previousPath"
    $nodeVersion = & $node --version
    if ($LASTEXITCODE -ne 0 -or $nodeVersion -notmatch '^v24\.') {
        throw "Desktop Node 24.x is required. Found $nodeVersion at $node"
    }
    & $node $pnpm @args
    $code = $LASTEXITCODE
} finally {
    $env:PATH = $previousPath
    $env:PATHEXT = $previousExt
    Pop-Location
}
exit $code
