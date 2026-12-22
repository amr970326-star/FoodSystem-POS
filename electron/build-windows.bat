@echo off
chcp 65001 >nul
echo === FoodSystem POS - Windows EXE Builder ===
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-windows.ps1"
if %ERRORLEVEL% NEQ 0 (
  echo.
  echo Build failed with exit code %ERRORLEVEL%.
  pause
  exit /b %ERRORLEVEL%
)
echo.
pause
