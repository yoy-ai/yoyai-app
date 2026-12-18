# YOY HQ — Windows Setup Script (PowerShell)
# Run this once after cloning the repo on a new Windows PC
# Usage: powershell -ExecutionPolicy Bypass -File scripts\setup-windows-hq.ps1

Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  YOY HQ — Windows Setup" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""

# 1. Check Node.js
Write-Host "[1/4] Checking Node.js..." -ForegroundColor Yellow
$nodeVersion = node --version 2>$null
if ($LASTEXITCODE -ne 0) {
    Write-Host "  ERROR: Node.js not found. Install from https://nodejs.org (LTS, v20+)" -ForegroundColor Red
    exit 1
}
Write-Host "  Node.js $nodeVersion found" -ForegroundColor Green

# 2. Install dependencies
Write-Host "[2/4] Installing npm dependencies..." -ForegroundColor Yellow
npm install
if ($LASTEXITCODE -ne 0) {
    Write-Host "  ERROR: npm install failed" -ForegroundColor Red
    exit 1
}
Write-Host "  Dependencies installed" -ForegroundColor Green

# 3. Create data directory
Write-Host "[3/4] Creating data directory..." -ForegroundColor Yellow
$dataDir = "C:\YOY\Alex"
if (-not (Test-Path $dataDir)) {
    New-Item -ItemType Directory -Path $dataDir -Force | Out-Null
    Write-Host "  Created $dataDir" -ForegroundColor Green
} else {
    Write-Host "  $dataDir already exists" -ForegroundColor Green
}

# 4. Run tests
Write-Host "[4/4] Running tests..." -ForegroundColor Yellow
npm test
if ($LASTEXITCODE -ne 0) {
    Write-Host "  WARNING: Some tests failed. Check output above." -ForegroundColor Red
} else {
    Write-Host "  All tests passed" -ForegroundColor Green
}

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  Setup complete!" -ForegroundColor Green
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "To launch Alex HQ:" -ForegroundColor White
Write-Host '  $env:YOY_BUILD_CONFIG=".\build-configs\yoy-alex.config.json"' -ForegroundColor White
Write-Host '  npx electron .' -ForegroundColor White
Write-Host ""
Write-Host "To pull latest updates:" -ForegroundColor White
Write-Host "  git pull origin dev" -ForegroundColor White
Write-Host ""
