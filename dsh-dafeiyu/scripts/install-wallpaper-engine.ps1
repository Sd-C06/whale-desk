[CmdletBinding()]
param(
    # Wallpaper Engine installation, projects\myprojects, or the project directory itself.
    [string]$TargetDir
)
$ErrorActionPreference = 'Stop'
$source = Join-Path $PSScriptRoot '..\wallpaper-engine\dafeiyu-bedroom'
$project = 'dafeiyu-bedroom'
if (-not $TargetDir) {
    $steam = (Get-ItemProperty -LiteralPath 'HKCU:\Software\Valve\Steam' -Name SteamPath -ErrorAction SilentlyContinue).SteamPath
    $libraries = @($steam, "${env:ProgramFiles(x86)}\Steam", "$env:ProgramFiles\Steam")
    if ($steam) {
        $vdf = Join-Path $steam 'steamapps\libraryfolders.vdf'
        if (Test-Path -LiteralPath $vdf -PathType Leaf) {
            foreach ($line in Get-Content -LiteralPath $vdf -Encoding UTF8) {
                if ($line -match '^\s*"path"\s+"(.+)"') { $libraries += $Matches[1].Replace('\\','\') }
            }
        }
    }
    foreach ($drive in Get-PSDrive -PSProvider FileSystem) {
        $libraries += @((Join-Path $drive.Root 'Steam'), (Join-Path $drive.Root 'SteamLibrary'))
    }
    foreach ($library in $libraries | Where-Object { $_ } | Select-Object -Unique) {
        $candidate = Join-Path $library 'steamapps\common\wallpaper_engine'
        if (Test-Path -LiteralPath (Join-Path $candidate 'projects') -PathType Container) {
            $TargetDir = $candidate
            break
        }
    }
    if (-not $TargetDir) { throw 'Wallpaper Engine not found. Specify -TargetDir with the wallpaper_engine folder.' }
}
$target = [IO.Path]::GetFullPath($ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($TargetDir)).TrimEnd('\','/')
switch (Split-Path -Path $target -Leaf) {
    'dafeiyu-bedroom' { $dest = $target }
    'myprojects' { $dest = Join-Path $target $project }
    default { $dest = Join-Path $target "projects\myprojects\$project" }
}
$manifest = Join-Path $source 'project.json'
$files = @('project.json','index.html','style.css','app.js','reactions.js','motion-player.js','preview.jpg')
$scenes = @(Get-ChildItem -LiteralPath (Join-Path $source 'scenes') -Filter '*.webp' -File)
if ($scenes.Count -ne 13) { throw 'Expected 13 bundled WebP scenes.' }
$files += @($scenes | ForEach-Object { 'scenes\' + $_.Name })
$motionSrc = Join-Path $source 'motion'
$motionFiles = @()
if (Test-Path -LiteralPath $motionSrc -PathType Container) {
    $motionFiles = @(Get-ChildItem -LiteralPath $motionSrc -File | Where-Object { $_.Extension -match '^\.(js|mp4|webm)$' })
    $manifestJs = Join-Path $motionSrc 'manifest.js'
    if (Test-Path -LiteralPath $manifestJs -PathType Leaf) {
        $manifestText = Get-Content -LiteralPath $manifestJs -Raw -Encoding UTF8
        foreach ($m in [regex]::Matches($manifestText, 'motion/([a-zA-Z0-9._-]+\.(?:webm|mp4))')) {
            $refFile = Join-Path $motionSrc $m.Groups[1].Value
            if (-not (Test-Path -LiteralPath $refFile -PathType Leaf)) {
                throw "Manifest references missing motion asset: motion\$($m.Groups[1].Value)"
            }
        }
    }
    $files += @($motionFiles | ForEach-Object { 'motion\' + $_.Name })
}
foreach ($file in $files) {
    if (-not (Test-Path -LiteralPath (Join-Path $source $file) -PathType Leaf)) { throw "Missing wallpaper file: $file" }
}
function Assert-WallpaperDestination([string]$Path) {
    if ((Test-Path -LiteralPath $Path) -and ((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw "Refusing to overwrite a linked destination: $Path"
    }
}
$destParent = Split-Path -Path $dest -Parent
if ($destParent) { Assert-WallpaperDestination $destParent }
Assert-WallpaperDestination $dest
Assert-WallpaperDestination (Join-Path $dest 'scenes')
$motionDest = Join-Path $dest 'motion'
if ($motionFiles.Count -gt 0) { Assert-WallpaperDestination $motionDest }
foreach ($file in $files) { Assert-WallpaperDestination (Join-Path $dest $file) }
if (Test-Path -LiteralPath $dest) {
    $existing = Join-Path $dest 'project.json'
    if (Test-Path -LiteralPath $existing) {
        $old = Get-Content -LiteralPath $existing -Raw -Encoding UTF8 | ConvertFrom-Json
        $new = Get-Content -LiteralPath $manifest -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($old.workshopid -or $old.title -ne $new.title) { throw "Existing published or unrelated project: $dest" }
    } elseif (Get-ChildItem -LiteralPath $dest -Force) { throw "Destination already contains other files: $dest" }
}
[void][IO.Directory]::CreateDirectory((Join-Path $dest 'scenes'))
if ($motionFiles.Count -gt 0) {
    [void][IO.Directory]::CreateDirectory($motionDest)
}
foreach ($file in $files) {
    Copy-Item -LiteralPath (Join-Path $source $file) -Destination (Join-Path $dest $file) -Force
}
if ($motionFiles.Count -gt 0) {
    $managedFile = Join-Path $motionDest '.dafeiyu-managed-motion.txt'
    Assert-WallpaperDestination $managedFile
    $keepMotion = @($motionFiles | ForEach-Object { $_.Name })
    if (Test-Path -LiteralPath $managedFile -PathType Leaf) {
        foreach ($oldName in @(Get-Content -LiteralPath $managedFile -Encoding UTF8 | Where-Object { $_ -and ($keepMotion -notcontains $_) })) {
            $oldPath = Join-Path $motionDest $oldName
            if ((Split-Path -Path $oldPath -Parent) -eq $motionDest -and (Test-Path -LiteralPath $oldPath -PathType Leaf)) {
                Assert-WallpaperDestination $oldPath
                Remove-Item -LiteralPath $oldPath -Force
            }
        }
    }
    Set-Content -LiteralPath $managedFile -Value $keepMotion -Encoding UTF8
}
Write-Host "已安装到 $dest"
Write-Host '请在 Wallpaper Engine 刷新已安装项目，选择「大肥鱼的深夜卧室 · 实时联动」。'
Write-Host '默认联动本机大肥鱼网关，未连接时按本地时间运行。'
Write-Host '如需发布，请用编辑器打开该工程，核对封面和素材授权，再选择「分享 → 发布到创意工坊」。'
