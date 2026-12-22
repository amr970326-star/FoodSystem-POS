$ErrorActionPreference = "Stop"

Write-Host "=== FoodSystem POS - Windows EXE Builder ===" -ForegroundColor Cyan

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
  Write-Error "Node.js 22+ is required. Please install it from https://nodejs.org/"
  exit 1
}

$nodeVer = (node -v)
Write-Host "Using Node.js $nodeVer" -ForegroundColor Green

Write-Host "`n[1/5] Installing dependencies (including Windows x64 optional bindings)..." -ForegroundColor Yellow
npm install --include=optional --no-audit --no-fund

Write-Host "`n[1.5/5] Diagnosing & verifying Windows x64 native bindings..." -ForegroundColor Yellow
node scripts/ensure-windows-bindings.mjs

Write-Host "`n[2/5] Building frontend (dist)..." -ForegroundColor Yellow
npm run build

Write-Host "`n[3/5] Bundling backend server (dist-server/server.mjs)..." -ForegroundColor Yellow
npx esbuild server.ts --bundle --platform=node --format=esm --packages=external --outfile=dist-server/server.mjs

Write-Host "`n[4/5] Installing Electron & electron-builder temporarily..." -ForegroundColor Yellow
npm install --no-save --include=optional --no-audit --no-fund electron@35 electron-builder@26

Write-Host "`n[5/5] Building Windows NSIS installer (EXE)..." -ForegroundColor Yellow
npx electron-builder --win nsis --x64 --config electron/electron-builder.json --publish never

Write-Host "`nDone! Your installer is ready inside the 'release' folder:" -ForegroundColor Green
Get-ChildItem -Path "release" -Filter "FoodSystem-POS-Setup-*.exe" | Format-Table Name, Length, LastWriteTime
