# YOY AI — Dev setup: copy shared dev API keys to local config
# Usage: npm run setup-dev  (or: powershell -File scripts\setup-dev.ps1)

$src  = Join-Path $PSScriptRoot "..\build-configs\dev-config.json"
$dest = Join-Path $env:APPDATA "yoyai\config.json"

if (-not (Test-Path $src)) {
    Write-Host "ERROR: dev-config.json not found at $src" -ForegroundColor Red
    exit 1
}

$destDir = Split-Path $dest
if (-not (Test-Path $destDir)) {
    New-Item -ItemType Directory -Path $destDir | Out-Null
}

if (Test-Path $dest) {
    Write-Host "WARNING: Existing config found - backing up to config.json.bak" -ForegroundColor Yellow
    Copy-Item $dest ($dest + ".bak")
}

Copy-Item $src $dest
Write-Host "Dev config copied to: $dest" -ForegroundColor Green
Write-Host "Launch YOY normally - all dev API keys are ready." -ForegroundColor Green
