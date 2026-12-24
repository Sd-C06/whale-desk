<#
.SYNOPSIS
  WhaleDesk (DSH Desktop AI Companion & Message Hub) One-Click Installer for Windows.
.DESCRIPTION
  Installs @dafeiyu/dsh-plugin and its 6 workspace packages into a DeepSeek Harness Desktop
  profile, provisions separated loopback bearer tokens, and optionally installs the Steam
  Wallpaper Engine 2K bedroom wallpaper and AstrBot QQ/ClawBot plugins.
#>
[CmdletBinding()]
param(
    [ValidateSet('link', 'portable')]
    [string]$Mode = 'link',
    [string]$InstallRoot = '',
    [string]$DshInstall = '',
    [string]$DshHome = '',
    [string]$Profile = '',
    [int]$GatewayPort = 47321,
    [string]$LocalDataRoot = '',
    [switch]$SkipBuild,
    [switch]$ForceBuild,
    [switch]$InstallWallpaper,
    [switch]$DeployAstrBot,
    [switch]$DryRun,
    [switch]$Uninstall,
    [switch]$Json
)

$ErrorActionPreference = 'Stop'
$utf8NoBom = [Text.UTF8Encoding]::new($false)
$packages = @('contracts', 'archive', 'scheduler', 'memory', 'brain', 'gateway', 'dsh-plugin')
$sourceRoot = [IO.Path]::GetFullPath($PSScriptRoot)

function Write-Info([string]$Msg) {
    if (-not $Json) { Write-Host $Msg }
}

function Write-AtomicUtf8([string]$Path, [string]$Content) {
    $dir = Split-Path -Parent $Path
    if ($dir -and -not (Test-Path -LiteralPath $dir)) {
        [void][IO.Directory]::CreateDirectory($dir)
    }
    $tmp = "$Path.tmp-$([guid]::NewGuid().ToString('N').Substring(0,8))"
    [IO.File]::WriteAllText($tmp, $Content, $utf8NoBom)
    try {
        if (Test-Path -LiteralPath $Path) {
            [IO.File]::Replace($tmp, $Path, $null)
        } else {
            [IO.File]::Move($tmp, $Path)
        }
    } catch {
        [IO.File]::Copy($tmp, $Path, $true)
        Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
    }
}

function New-HexToken([int]$Bytes = 32) {
    $buf = New-Object byte[] $Bytes
    $rng = [System.Security.Cryptography.RandomNumberGenerator]::Create()
    try { $rng.GetBytes($buf) } finally { $rng.Dispose() }
    return ([BitConverter]::ToString($buf) -replace '-', '').ToLowerInvariant()
}

function Ensure-TokenFile([string]$Path) {
    if (Test-Path -LiteralPath $Path -PathType Leaf) {
        $existing = ([IO.File]::ReadAllText($Path, [Text.Encoding]::UTF8)).Trim()
        if ($existing.Length -ge 16) {
            return @{ token = $existing; created = $false }
        }
    }
    $tok = New-HexToken 32
    if (-not $DryRun) {
        Write-AtomicUtf8 $Path ($tok + "`n")
    }
    return @{ token = $tok; created = $true }
}

function Find-DshDesktop([string]$Explicit) {
    $candidates = @()
    if ($Explicit) { $candidates += $Explicit }
    if ($env:DSH_DESKTOP_INSTALL) { $candidates += $env:DSH_DESKTOP_INSTALL }
    $candidates += @(
        (Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness'),
        (Join-Path $env:LOCALAPPDATA 'Programs\DSH Desktop'),
        (Join-Path $env:LOCALAPPDATA 'DeepSeek Harness'),
        (Join-Path $env:ProgramFiles 'DeepSeek Harness'),
        (Join-Path $env:ProgramFiles 'DSH Desktop'),
        'D:\Agent\DSH Desktop'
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
        if (Test-Path -LiteralPath (Join-Path $cand 'DeepSeek Harness.exe') -PathType Leaf) {
            return [IO.Path]::GetFullPath($cand)
        }
    }
    return $null
}

function To-SlashPath([string]$Path) {
    return ([IO.Path]::GetFullPath($Path)) -replace '\\', '/'
}

function Backup-IfExists([string]$Path, [string]$Stamp) {
    if (-not $DryRun -and (Test-Path -LiteralPath $Path -PathType Leaf)) {
        $bak = "$Path.bak-$Stamp"
        Copy-Item -LiteralPath $Path -Destination $bak -Force
        return $bak
    }
    return $null
}

function Remove-JunctionOrDir([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return }
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) {
        [IO.Directory]::Delete($Path, $false)
    } else {
        Remove-Item -LiteralPath $Path -Recurse -Force
    }
}

function Split-YamlTopLevelBlocks([string]$RawText) {
    $lines = $RawText -split "`r?`n"
    $preamble = New-Object System.Collections.Generic.List[string]
    $blocks = New-Object System.Collections.Generic.List[object]
    $current = $null
    foreach ($line in $lines) {
        if ($line -match '^-\s') {
            if ($null -ne $current) { $blocks.Add($current) }
            $current = New-Object System.Collections.Generic.List[string]
            $current.Add($line)
        } elseif ($null -ne $current) {
            $current.Add($line)
        } else {
            $preamble.Add($line)
        }
    }
    if ($null -ne $current) { $blocks.Add($current) }
    return @{ preamble = $preamble; blocks = $blocks }
}

function Is-DafeiyuYamlBlock([System.Collections.Generic.List[string]]$Block) {
    $joined = $Block -join "`n"
    return ($joined -match '(?m)^-\s+id:\s*["'']?dafeiyu["'']?\s*$') -or
           ($joined -match '(?m)^\s+name:\s*["'']?@dafeiyu/dsh-plugin["'']?\s*$')
}

function Extract-PreservedConfigLines([System.Collections.Generic.List[string]]$Block) {
    # Keep user-configured optional keys inside config: (e.g. group_notes, coordination, hindsight_url, etc.)
    $managed = @('data_root', 'gateway_port', 'owner_bearer_token', 'clawbot_bearer_token', 'active_bank', 'extraction_mode')
    $preserved = New-Object System.Collections.Generic.List[string]
    $inConfig = $false
    $keepNested = $false
    foreach ($line in $Block) {
        if (-not $inConfig) {
            if ($line -match '^  config:\s*$') { $inConfig = $true }
            continue
        }
        if ($line -match '^\S' -or ($line -match '^  \S' -and $line -notmatch '^    ')) {
            break
        }
        if ($line -match '^    ([A-Za-z0-9_]+):') {
            $key = $Matches[1]
            $keepNested = ($managed -notcontains $key)
            if ($keepNested) { $preserved.Add($line) }
        } elseif ($keepNested -and $line -match '^      ') {
            $preserved.Add($line)
        }
    }
    return $preserved
}

function Build-DafeiyuYamlBlock([string]$DataRootSlash, [int]$Port, [string]$OwnerTok, [string]$ClawTok, [System.Collections.Generic.List[string]]$ExtraLines) {
    $out = New-Object System.Collections.Generic.List[string]
    $out.Add('- id: dafeiyu')
    $out.Add('  name: "@dafeiyu/dsh-plugin"')
    $out.Add('  config:')
    $out.Add("    data_root: $DataRootSlash")
    $out.Add("    gateway_port: $Port")
    $out.Add("    owner_bearer_token: $OwnerTok")
    $out.Add("    clawbot_bearer_token: $ClawTok")
    $out.Add('    active_bank: dafeiyu-curated-v1')
    $out.Add('    extraction_mode: chunks')
    if ($ExtraLines) {
        foreach ($l in $ExtraLines) { $out.Add($l) }
    }
    return $out
}

function Copy-PortableTree([string]$Src, [string]$Dst) {
    if ([IO.Path]::GetFullPath($Src).TrimEnd('\') -eq [IO.Path]::GetFullPath($Dst).TrimEnd('\')) {
        return
    }
    [void][IO.Directory]::CreateDirectory($Dst)
    $topItems = @(
        'install.ps1', '一键安装.cmd', '打开大肥鱼.cmd', 'AGENT_SETUP.md', 'README.md', 'LICENSE', 'THIRD_PARTY_NOTICES.md',
        'qq-adapter', 'wechat-adapter', 'clawbot-adapter', 'phone-adapter',
        'dsh-dafeiyu\package.json', 'dsh-dafeiyu\pnpm-workspace.yaml', 'dsh-dafeiyu\pnpm-lock.yaml',
        'dsh-dafeiyu\scripts', 'dsh-dafeiyu\wallpaper-engine'
    )
    foreach ($rel in $topItems) {
        $srcPath = Join-Path $Src $rel
        if (-not (Test-Path -LiteralPath $srcPath)) { continue }
        $dstPath = Join-Path $Dst $rel
        $dstParent = Split-Path -Parent $dstPath
        if ($dstParent -and -not (Test-Path -LiteralPath $dstParent)) {
            [void][IO.Directory]::CreateDirectory($dstParent)
        }
        if (Test-Path -LiteralPath $srcPath -PathType Container) {
            if (Test-Path -LiteralPath $dstPath) { Remove-Item -LiteralPath $dstPath -Recurse -Force }
            Copy-Item -LiteralPath $srcPath -Destination $dstPath -Recurse -Force
            # Clean python bytecode caches if any
            Get-ChildItem -LiteralPath $dstPath -Directory -Filter '__pycache__' -Recurse -ErrorAction SilentlyContinue |
                Remove-Item -Recurse -Force -ErrorAction SilentlyContinue
        } else {
            Copy-Item -LiteralPath $srcPath -Destination $dstPath -Force
        }
    }
    foreach ($pkg in $packages) {
        $pkgSrc = Join-Path $Src "dsh-dafeiyu\packages\$pkg"
        $pkgDst = Join-Path $Dst "dsh-dafeiyu\packages\$pkg"
        [void][IO.Directory]::CreateDirectory($pkgDst)
        $subItems = @('package.json', 'dist')
        if ($pkg -eq 'dsh-plugin') { $subItems += @('room-assets', 'cordis.patch.yml') }
        foreach ($sub in $subItems) {
            $s = Join-Path $pkgSrc $sub
            if (-not (Test-Path -LiteralPath $s)) { continue }
            $d = Join-Path $pkgDst $sub
            if (Test-Path -LiteralPath $d) { Remove-Item -LiteralPath $d -Recurse -Force }
            Copy-Item -LiteralPath $s -Destination $d -Recurse -Force
        }
    }
}

# Resolve target DSH home & profile
$resolvedDshHome = if ($DshHome) { $DshHome } elseif ($env:DSH_HOME) { $env:DSH_HOME } else { Join-Path $env:USERPROFILE '.dsh' }
$resolvedProfile = if ($Profile) { $Profile } elseif ($env:DSH_PROFILE) { $env:DSH_PROFILE } else { 'desktop' }
$profileDir = [IO.Path]::GetFullPath((Join-Path $resolvedDshHome "profiles\$resolvedProfile"))
$dataRoot = Join-Path $profileDir 'dafeiyu'
$resolvedLocalData = if ($LocalDataRoot) { [IO.Path]::GetFullPath($LocalDataRoot) } else { Join-Path $env:LOCALAPPDATA 'Dafeiyu' }
$credDir = Join-Path $resolvedLocalData 'credentials'
$pkgJsonPath = Join-Path $profileDir 'package.json'
$cordisYmlPath = Join-Path $profileDir 'cordis.patch.yml'
$stamp = (Get-Date).ToString('yyyyMMdd-HHmmss')

$summary = [ordered]@{
    action = if ($Uninstall) { 'uninstall' } else { 'install' }
    mode = $Mode
    dry_run = [bool]$DryRun
    profile_dir = $profileDir
    data_root = $dataRoot
    gateway_url = "http://127.0.0.1:$GatewayPort"
    dsh_install = $null
    app_root = $null
    owner_token_file = (Join-Path $credDir 'owner.token')
    clawbot_token_file = (Join-Path $credDir 'clawbot.token')
    backups = @()
    wallpaper_installed = $false
    astrbot_deployed = $false
    warnings = @()
}

if ($Uninstall) {
    Write-Info "=== WhaleDesk 卸载（保留聊天与记忆数据） ==="
    if (-not (Test-Path -LiteralPath $profileDir)) {
        Write-Info "未找到 DSH Profile 目录：$profileDir，无需清理。"
        if ($Json) { $summary | ConvertTo-Json -Depth 6 }
        exit 0
    }
    $scopeDir = Join-Path $profileDir 'node_modules\@dafeiyu'
    foreach ($pkg in $packages) {
        $linkPath = Join-Path $scopeDir $pkg
        if (Test-Path -LiteralPath $linkPath) {
            Write-Info "移除插件链接：$linkPath"
            if (-not $DryRun) { Remove-JunctionOrDir $linkPath }
        }
    }
    if (Test-Path -LiteralPath $pkgJsonPath -PathType Leaf) {
        $bak = Backup-IfExists $pkgJsonPath "pre-whaledesk-uninstall-$stamp"
        if ($bak) { $summary.backups += $bak }
        $pkgObj = Get-Content -LiteralPath $pkgJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
        if ($pkgObj.dependencies) {
            foreach ($pkg in $packages) {
                $depName = "@dafeiyu/$pkg"
                if ($pkgObj.dependencies.PSObject.Properties.Name -contains $depName) {
                    $pkgObj.dependencies.PSObject.Properties.Remove($depName)
                }
            }
        }
        if ($pkgObj.dsh -and $pkgObj.dsh.profile -and $pkgObj.dsh.profile.bundles) {
            $pkgObj.dsh.profile.bundles = @($pkgObj.dsh.profile.bundles | Where-Object { $_ -ne '@dafeiyu/dsh-plugin' })
        }
        if (-not $DryRun) {
            Write-AtomicUtf8 $pkgJsonPath (($pkgObj | ConvertTo-Json -Depth 20) + "`n")
        }
    }
    if (Test-Path -LiteralPath $cordisYmlPath -PathType Leaf) {
        $bak = Backup-IfExists $cordisYmlPath "pre-whaledesk-uninstall-$stamp"
        if ($bak) { $summary.backups += $bak }
        $rawYml = [IO.File]::ReadAllText($cordisYmlPath, [Text.Encoding]::UTF8)
        $parsed = Split-YamlTopLevelBlocks $rawYml
        $kept = New-Object System.Collections.Generic.List[string]
        foreach ($l in $parsed.preamble) { $kept.Add($l) }
        foreach ($b in $parsed.blocks) {
            if (-not (Is-DafeiyuYamlBlock $b)) {
                foreach ($l in $b) { $kept.Add($l) }
            }
        }
        $outYml = (($kept -join "`n").TrimEnd()) + "`n"
        if (-not $DryRun) {
            Write-AtomicUtf8 $cordisYmlPath $outYml
        }
    }
    Write-Info "卸载完成。已保留你的历史数据目录：$dataRoot 与凭据目录：$credDir。"
    Write-Info "请重启 DeepSeek Harness Desktop 使变更生效。"
    if ($Json) { $summary | ConvertTo-Json -Depth 6 }
    exit 0
}

Write-Info "=== WhaleDesk 一键安装（模式：$Mode）==="
$detectedDsh = Find-DshDesktop $DshInstall
$summary.dsh_install = $detectedDsh
if ($detectedDsh) {
    Write-Info "已定位 DeepSeek Harness Desktop：$detectedDsh"
} else {
    $summary.warnings += '未自动探测到 DeepSeek Harness.exe 安装目录；若需从源码编译，请通过 -DshInstall 指定路径。'
    Write-Info "[提示] 未自动探测到 DeepSeek Harness.exe（若安装包自带预编译 dist 仍可直接安装）。"
}

# Check whether prebuilt dist artifacts already exist
$missingDist = @()
foreach ($pkg in $packages) {
    $entry = Join-Path $sourceRoot "dsh-dafeiyu\packages\$pkg\dist\index.js"
    if (-not (Test-Path -LiteralPath $entry -PathType Leaf)) { $missingDist += $pkg }
}
if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot 'dsh-dafeiyu\packages\dsh-plugin\dist\client.js') -PathType Leaf)) {
    $missingDist += 'dsh-plugin/client'
}

$needBuild = $ForceBuild -or (($missingDist.Count -gt 0) -and (-not $SkipBuild))
if ($needBuild) {
    if (-not $detectedDsh) {
        throw "缺少预编译产物（$($missingDist -join ', ')），且未找到 DeepSeek Harness Desktop 安装目录。请传入 -DshInstall <安装目录> 或设置环境变量 DSH_DESKTOP_INSTALL 后重试。"
    }
    Write-Info "正在使用 DSH Desktop 内置 Node 24/pnpm 编译 7 个核心包..."
    if (-not $DryRun) {
        $prevDshEnv = $env:DSH_DESKTOP_INSTALL
        $env:DSH_DESKTOP_INSTALL = $detectedDsh
        try {
            $runner = Join-Path $sourceRoot 'dsh-dafeiyu\scripts\run-pnpm.ps1'
            if (-not (Test-Path -LiteralPath (Join-Path $sourceRoot 'dsh-dafeiyu\node_modules') -PathType Container)) {
                & $runner install --frozen-lockfile
                if ($LASTEXITCODE -ne 0) { throw "pnpm install 失败（退出码 $LASTEXITCODE）" }
            }
            & $runner -r build
            if ($LASTEXITCODE -ne 0) { throw "pnpm -r build 失败（退出码 $LASTEXITCODE）" }
        } finally {
            $env:DSH_DESKTOP_INSTALL = $prevDshEnv
        }
    }
} elseif ($missingDist.Count -gt 0) {
    throw "指定了 -SkipBuild，但缺少以下编译产物：$($missingDist -join ', ')"
} else {
    Write-Info "检测到预编译核心包完整，跳过编译步骤。"
}

# Ensure bundled wallpaper-engine assets exist inside dsh-plugin/dist (supports compact release ZIPs)
$wpSrc = Join-Path $sourceRoot 'dsh-dafeiyu\wallpaper-engine\dafeiyu-bedroom'
$wpDist = Join-Path $sourceRoot 'dsh-dafeiyu\packages\dsh-plugin\dist\wallpaper-engine\dafeiyu-bedroom'
if ((Test-Path -LiteralPath $wpSrc -PathType Container) -and -not (Test-Path -LiteralPath (Join-Path $wpDist 'project.json') -PathType Leaf)) {
    Write-Info "正在同步动态卧室与壁纸素材到插件运行目录..."
    if (-not $DryRun) {
        [void][IO.Directory]::CreateDirectory((Split-Path -Parent $wpDist))
        Copy-Item -LiteralPath $wpSrc -Destination $wpDist -Recurse -Force
    }
}

# Resolve permanent app root
$appRoot = $sourceRoot
if ($Mode -eq 'portable') {
    $appRoot = if ($InstallRoot) { [IO.Path]::GetFullPath($InstallRoot) } else { Join-Path $env:LOCALAPPDATA 'WhaleDesk\app' }
    Write-Info "正在以独立便携模式安装应用文件到：$appRoot"
    if (-not $DryRun) {
        Copy-PortableTree $sourceRoot $appRoot
        $portableWpSrc = Join-Path $appRoot 'dsh-dafeiyu\wallpaper-engine\dafeiyu-bedroom'
        $portableWpDist = Join-Path $appRoot 'dsh-dafeiyu\packages\dsh-plugin\dist\wallpaper-engine\dafeiyu-bedroom'
        if ((Test-Path -LiteralPath $portableWpSrc) -and -not (Test-Path -LiteralPath (Join-Path $portableWpDist 'project.json'))) {
            [void][IO.Directory]::CreateDirectory((Split-Path -Parent $portableWpDist))
            Copy-Item -LiteralPath $portableWpSrc -Destination $portableWpDist -Recurse -Force
        }
    }
}
$summary.app_root = $appRoot

# Provision separated loopback bearer tokens (never overwriting existing ones)
$ownerTokRes = Ensure-TokenFile (Join-Path $credDir 'owner.token')
$clawTokRes = Ensure-TokenFile (Join-Path $credDir 'clawbot.token')
Write-Info ("本机凭据：" + $(if ($ownerTokRes.created) { "已生成 owner.token" } else { "沿用已有 owner.token" }) + "，" + $(if ($clawTokRes.created) { "已生成 clawbot.token" } else { "沿用已有 clawbot.token" }))

# Prepare profile directories and junctions
if (-not $DryRun) {
    [void][IO.Directory]::CreateDirectory($profileDir)
    [void][IO.Directory]::CreateDirectory($dataRoot)
}
$scopeDir = Join-Path $profileDir 'node_modules\@dafeiyu'
if (-not $DryRun) {
    [void][IO.Directory]::CreateDirectory($scopeDir)
}
foreach ($pkg in $packages) {
    $targetPkg = Join-Path $appRoot "dsh-dafeiyu\packages\$pkg"
    $linkPath = Join-Path $scopeDir $pkg
    if (-not $DryRun) {
        Remove-JunctionOrDir $linkPath
        New-Item -ItemType Junction -Path $linkPath -Target $targetPkg | Out-Null
    }
}
Write-Info "已挂接 7 个 @dafeiyu/* 核心包到 $scopeDir"

# Update profile package.json safely
$bakPkg = Backup-IfExists $pkgJsonPath "pre-whaledesk-$stamp"
if ($bakPkg) { $summary.backups += $bakPkg }
if (Test-Path -LiteralPath $pkgJsonPath -PathType Leaf) {
    $pkgObj = Get-Content -LiteralPath $pkgJsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
} else {
    $pkgObj = [pscustomobject]@{
        name = "dsh-profile-$resolvedProfile"
        private = $true
        dependencies = [pscustomobject]@{}
        dsh = [pscustomobject]@{
            profile = [pscustomobject]@{
                bundles = @('@deepseek-ai/dsh-base', '@deepseek-ai/dsh-web-app')
            }
        }
    }
}
if (-not $pkgObj.dependencies) {
    $pkgObj | Add-Member -NotePropertyName dependencies -NotePropertyValue ([pscustomobject]@{}) -Force
}
foreach ($pkg in $packages) {
    $depName = "@dafeiyu/$pkg"
    $depVal = "link:" + (To-SlashPath (Join-Path $appRoot "dsh-dafeiyu\packages\$pkg"))
    $pkgObj.dependencies | Add-Member -NotePropertyName $depName -NotePropertyValue $depVal -Force
}
if (-not $pkgObj.dsh) { $pkgObj | Add-Member -NotePropertyName dsh -NotePropertyValue ([pscustomobject]@{}) -Force }
if (-not $pkgObj.dsh.profile) { $pkgObj.dsh | Add-Member -NotePropertyName profile -NotePropertyValue ([pscustomobject]@{}) -Force }
$bundles = @()
if ($pkgObj.dsh.profile.bundles) { $bundles = @($pkgObj.dsh.profile.bundles) }
if ($bundles -notcontains '@dafeiyu/dsh-plugin') { $bundles += '@dafeiyu/dsh-plugin' }
$pkgObj.dsh.profile | Add-Member -NotePropertyName bundles -NotePropertyValue $bundles -Force
if (-not $DryRun) {
    Write-AtomicUtf8 $pkgJsonPath (($pkgObj | ConvertTo-Json -Depth 20) + "`n")
}
Write-Info "已更新 $pkgJsonPath"

# Update profile cordis.patch.yml safely (preserving user's other plugins & optional dafeiyu fields)
$bakYml = Backup-IfExists $cordisYmlPath "pre-whaledesk-$stamp"
if ($bakYml) { $summary.backups += $bakYml }
$dataRootSlash = To-SlashPath $dataRoot
$existingRaw = if (Test-Path -LiteralPath $cordisYmlPath -PathType Leaf) {
    [IO.File]::ReadAllText($cordisYmlPath, [Text.Encoding]::UTF8)
} else { '' }
$parsed = Split-YamlTopLevelBlocks $existingRaw
$newLines = New-Object System.Collections.Generic.List[string]
foreach ($l in $parsed.preamble) { $newLines.Add($l) }
$replaced = $false
foreach ($b in $parsed.blocks) {
    if (Is-DafeiyuYamlBlock $b) {
        if (-not $replaced) {
            $extra = Extract-PreservedConfigLines $b
            $fresh = Build-DafeiyuYamlBlock $dataRootSlash $GatewayPort $ownerTokRes.token $clawTokRes.token $extra
            foreach ($l in $fresh) { $newLines.Add($l) }
            $replaced = $true
        }
    } else {
        foreach ($l in $b) { $newLines.Add($l) }
    }
}
if (-not $replaced) {
    $fresh = Build-DafeiyuYamlBlock $dataRootSlash $GatewayPort $ownerTokRes.token $clawTokRes.token $null
    foreach ($l in $fresh) { $newLines.Add($l) }
}
$finalYml = (($newLines -join "`n").TrimEnd()) + "`n"
if (-not $DryRun) {
    Write-AtomicUtf8 $cordisYmlPath $finalYml
}
Write-Info "已更新 $cordisYmlPath"

# Optional: Install Steam Wallpaper Engine live bedroom project
if ($InstallWallpaper) {
    $wpScript = Join-Path $appRoot 'dsh-dafeiyu\scripts\install-wallpaper-engine.ps1'
    if (Test-Path -LiteralPath $wpScript -PathType Leaf) {
        try {
            if (-not $DryRun) { & $wpScript }
            $summary.wallpaper_installed = $true
        } catch {
            $summary.warnings += "Wallpaper Engine 安装跳过：$($_.Exception.Message)"
            Write-Info "[跳过] Wallpaper Engine：$($_.Exception.Message)"
        }
    }
}

# Optional: Deploy AstrBot QQ + ClawBot plugins
if ($DeployAstrBot) {
    $deployScript = Join-Path $appRoot 'qq-adapter\deploy.ps1'
    if (Test-Path -LiteralPath $deployScript -PathType Leaf) {
        try {
            if (-not $DryRun) { & $deployScript }
            $summary.astrbot_deployed = $true
        } catch {
            $summary.warnings += "AstrBot 插件部署提示：$($_.Exception.Message)"
            Write-Info "[提示] AstrBot 插件部署：$($_.Exception.Message)"
        }
    }
}

Write-Info ""
Write-Info "=== 安装完成 ==="
Write-Info "1. 重启或启动 DeepSeek Harness Desktop（右侧/左侧栏会出现「大肥鱼」工作台，含 2.5D 动态卧室）。"
Write-Info "2. 验证网关在线：打开 http://127.0.0.1:$GatewayPort/api/health 应返回 ok / bf65-console。"
Write-Info "3. 打开「设置 → 模型与路由」选择宿主模型或添加任意 OpenAI 兼容自定义供应商，并在「我是谁」填写你的称呼。"
Write-Info "4. 如需接入 QQ（SnowLuma + AstrBot）、微信 ClawBot、PC 微信或备用机，请参阅 AGENT_SETUP.md。"
if ($Mode -eq 'portable') {
    Write-Info "5. 便携模式文件已永久安装至 $appRoot ，原解压目录可安全删除。"
}
if ($Json) {
    $summary | ConvertTo-Json -Depth 6
}
