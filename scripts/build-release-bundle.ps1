<#
.SYNOPSIS
  Build a clean, privacy-audited public GitHub mirror and a prebuilt offline one-click installer ZIP.
.DESCRIPTION
  Produces:
    1. <OutDir>/repo/  - Clean public source tree (zero internal dev logs, zero secrets, zero personal paths)
    2. <OutDir>/<ReleaseName>-installer.zip - Prebuilt offline one-click installer (includes dist/ + 2K WebM)
#>
[CmdletBinding()]
param(
    [string]$OutDir = '',
    [string]$ReleaseName = 'whale-desk',
    [string[]]$ExtraForbiddenPatterns = @(),
    [switch]$SkipBuild,
    [switch]$ZipOnly
)

$ErrorActionPreference = 'Stop'
$repoRoot = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
if (-not $OutDir) {
    $OutDir = Join-Path ([IO.Path]::GetTempPath()) ("$ReleaseName-release-" + (Get-Date).ToString('yyyyMMdd-HHmmss'))
}
$OutDir = [IO.Path]::GetFullPath($OutDir)
$publicRepo = Join-Path $OutDir 'repo'
$bundleStage = Join-Path $OutDir 'installer-stage'
$zipPath = Join-Path $OutDir "$ReleaseName-installer.zip"

$packages = @('contracts', 'archive', 'scheduler', 'memory', 'brain', 'gateway', 'dsh-plugin')

if (-not $SkipBuild) {
    Write-Host '[1/4] 编译 7 个工作区包...'
    $runner = Join-Path $repoRoot 'dsh-dafeiyu\scripts\run-pnpm.ps1'
    & $runner -r build
    if ($LASTEXITCODE -ne 0) { throw "构建失败（退出码 $LASTEXITCODE）" }
}

if (Test-Path -LiteralPath $OutDir) { Remove-Item -LiteralPath $OutDir -Recurse -Force }
[void][IO.Directory]::CreateDirectory($publicRepo)
[void][IO.Directory]::CreateDirectory($bundleStage)

function Copy-CleanTree([string]$SrcBase, [string]$DstBase, [bool]$IncludeDist) {
    $topFiles = @(
        '.gitignore', 'README.md', 'AGENT_SETUP.md', 'install.ps1', '一键安装.cmd', '打开大肥鱼.cmd', 'LICENSE', 'THIRD_PARTY_NOTICES.md'
    )
    foreach ($f in $topFiles) {
        $s = Join-Path $SrcBase $f
        if (Test-Path -LiteralPath $s -PathType Leaf) {
            Copy-Item -LiteralPath $s -Destination (Join-Path $DstBase $f) -Force
        }
    }
    if (Test-Path -LiteralPath (Join-Path $SrcBase 'scripts\build-release-bundle.ps1') -PathType Leaf) {
        [void][IO.Directory]::CreateDirectory((Join-Path $DstBase 'scripts'))
        Copy-Item -LiteralPath (Join-Path $SrcBase 'scripts\build-release-bundle.ps1') -Destination (Join-Path $DstBase 'scripts\build-release-bundle.ps1') -Force
    }
    # Public docs (exclude docs/process internal logs/history/handoffs)
    foreach ($docItem in @('docs\index.md', 'docs\handbook.md', 'docs\architecture', 'docs\modules')) {
        $s = Join-Path $SrcBase $docItem
        if (-not (Test-Path -LiteralPath $s)) { continue }
        $d = Join-Path $DstBase $docItem
        [void][IO.Directory]::CreateDirectory((Split-Path -Parent $d))
        Copy-Item -LiteralPath $s -Destination $d -Recurse -Force
    }
    # Adapters (source + tests + config examples, never venv/pycache/runtime data)
    foreach ($adapter in @('qq-adapter', 'wechat-adapter', 'clawbot-adapter', 'phone-adapter')) {
        $s = Join-Path $SrcBase $adapter
        $d = Join-Path $DstBase $adapter
        [void][IO.Directory]::CreateDirectory($d)
        Get-ChildItem -LiteralPath $s -Force | Where-Object {
            $_.Name -notin @('__pycache__', '.venv', 'venv', 'node_modules', '.pytest_cache') -and
            $_.Extension -notin @('.pyc', '.pyo', '.log', '.sqlite3', '.token')
        } | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $d $_.Name) -Recurse -Force
        }
        Get-ChildItem -LiteralPath $d -Directory -Filter '__pycache__' -Recurse -ErrorAction SilentlyContinue |
            Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
        Get-ChildItem -LiteralPath $d -File -Include '*.pyc','*.pyo' -Recurse -ErrorAction SilentlyContinue |
            Remove-Item -Force -ErrorAction SilentlyContinue
    }
    # dsh-dafeiyu workspace
    $wsSrc = Join-Path $SrcBase 'dsh-dafeiyu'
    $wsDst = Join-Path $DstBase 'dsh-dafeiyu'
    [void][IO.Directory]::CreateDirectory($wsDst)
    foreach ($item in @('package.json', 'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'tsconfig.base.json', 'scripts', 'tests', 'wallpaper-engine')) {
        $s = Join-Path $wsSrc $item
        if (Test-Path -LiteralPath $s) {
            Copy-Item -LiteralPath $s -Destination (Join-Path $wsDst $item) -Recurse -Force
        }
    }
    foreach ($pkg in $packages) {
        $pSrc = Join-Path $wsSrc "packages\$pkg"
        $pDst = Join-Path $wsDst "packages\$pkg"
        [void][IO.Directory]::CreateDirectory($pDst)
        Get-ChildItem -LiteralPath $pSrc -Force | Where-Object {
            $_.Name -notin @('node_modules', 'dist', '__pycache__')
        } | ForEach-Object {
            Copy-Item -LiteralPath $_.FullName -Destination (Join-Path $pDst $_.Name) -Recurse -Force
        }
        if ($IncludeDist) {
            $distSrc = Join-Path $pSrc 'dist'
            $distDst = Join-Path $pDst 'dist'
            if (Test-Path -LiteralPath $distSrc) {
                Copy-Item -LiteralPath $distSrc -Destination $distDst -Recurse -Force
                # Deduplicate 43 MiB wallpaper-engine in ZIP; install.ps1 auto-syncs from dsh-dafeiyu/wallpaper-engine!
                $dupWp = Join-Path $distDst 'wallpaper-engine'
                if (Test-Path -LiteralPath $dupWp) {
                    Remove-Item -LiteralPath $dupWp -Recurse -Force
                }
            }
        }
    }
}

Write-Host '[2/4] 导出纯净开源目录与离线安装包暂存目录...'
Copy-CleanTree $repoRoot $publicRepo $false
Copy-CleanTree $repoRoot $bundleStage $true

# Privacy & security audit gate on BOTH exported trees
Write-Host '[3/4] 执行自动隐私与密钥安全门禁扫描...'
$scanRoots = @($publicRepo, $bundleStage)
$binaryExts = @('.png','.jpg','.jpeg','.webp','.webm','.mp4','.zip','.ico','.woff2','.ttf','.pyc')
$forbiddenNames = @('owner.token', 'clawbot.token', 'llm-providers.json', 'archive.sqlite3', 'state.sqlite3', 'dafeiyu2-workflow.mp4')
$secretPatterns = @(
    @{ name = 'wxid'; rx = '\bwxid_[A-Za-z0-9_-]+' },
    @{ name = 'cn_mobile'; rx = '(?<!\d)1[3-9]\d{9}(?!\d)' },
    @{ name = 'live_api_key'; rx = '\bsk-(?!neutral-|secret-key-)[A-Za-z0-9_-]{20,}' }
)
if ($env:USERNAME -and $env:USERNAME.Length -ge 3) {
    $secretPatterns += @{ name = 'local_username'; rx = [regex]::Escape($env:USERNAME) }
}
foreach ($extra in $ExtraForbiddenPatterns) {
    if ($extra) { $secretPatterns += @{ name = 'extra_forbidden'; rx = $extra } }
}
$violations = New-Object System.Collections.Generic.List[string]
foreach ($root in $scanRoots) {
    Get-ChildItem -LiteralPath $root -File -Recurse | ForEach-Object {
        $rel = $_.FullName.Substring($root.Length + 1)
        if ($forbiddenNames -contains $_.Name) {
            $violations.Add("禁止文件: $rel")
            return
        }
        if ($_.Length -gt 50MB) {
            $violations.Add("超大文件 (>50MB): $rel ($([math]::Round($_.Length/1MB,2)) MB)")
        }
        if ($binaryExts -contains $_.Extension.ToLowerInvariant()) { return }
        $txt = [IO.File]::ReadAllText($_.FullName, [Text.Encoding]::UTF8)
        foreach ($p in $secretPatterns) {
            if ($txt -match $p.rx) {
                $violations.Add("敏感匹配 [$($p.name)]: $rel -> $($Matches[0])")
            }
        }
    }
}
if ($violations.Count -gt 0) {
    Write-Error ("隐私门禁拦截！发现 $($violations.Count) 项问题：`n" + ($violations -join "`n"))
    exit 1
}
Write-Host '隐私门禁扫描通过：0 密钥、0 个人账号、0 禁止文件、0 超限文件。'

Write-Host '[4/4] 生成离线预编译一键安装包 ZIP...'
if (Test-Path -LiteralPath $zipPath) { Remove-Item -LiteralPath $zipPath -Force }
Compress-Archive -Path (Join-Path $bundleStage '*') -DestinationPath $zipPath -CompressionLevel Optimal
$zipSizeMb = [math]::Round((Get-Item -LiteralPath $zipPath).Length / 1MB, 2)
Write-Host "纯净开源仓库目录：$publicRepo"
Write-Host "离线一键安装包：$zipPath ($zipSizeMb MB)"
if ($ZipOnly) {
    Remove-Item -LiteralPath $publicRepo -Recurse -Force -ErrorAction SilentlyContinue
}
Remove-Item -LiteralPath $bundleStage -Recurse -Force -ErrorAction SilentlyContinue
