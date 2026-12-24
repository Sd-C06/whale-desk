# Compatibility entry points share the Windows manager and its per-service mutex.
param(
    [Parameter(Mandatory)][ValidateSet('inspect', 'start', 'stop')][string]$Action,
    [Parameter(Mandatory)][ValidateSet('astrbot', 'qq_onebot', 'wechat', 'phone_adapter')][string]$Service,
    [string]$WorkDirectory
)

$ErrorActionPreference = 'Stop'
$python = Join-Path $env:APPDATA 'uv\tools\astrbot\Scripts\python.exe'
$manager = Join-Path $PSScriptRoot 'windows-services.py'
if ($WorkDirectory) {
    $variable = if ($Service -eq 'wechat') { 'DAFEIYU_WECHAT_DIR' } else { 'DAFEIYU_PHONE_DIR' }
    $previous = [Environment]::GetEnvironmentVariable($variable)
    [Environment]::SetEnvironmentVariable($variable, $WorkDirectory)
}
try {
    $result = & $python -I -X utf8 $manager $Action $Service
    if ($LASTEXITCODE -ne 0) { throw "Windows service manager failed to $Action $Service." }
    if ($Action -eq 'inspect') { ($result | ConvertFrom-Json).$Service }
} finally {
    if ($WorkDirectory) { [Environment]::SetEnvironmentVariable($variable, $previous) }
}
