@echo off
setlocal
cd /d "%~dp0"
if not exist ".venv\Scripts\python.exe" (
  uv sync --locked --python 3.12
  if errorlevel 1 goto failed
)
cd desktop
if not exist "node_modules\electron\install.js" (
  call npm.cmd ci --no-audit --no-fund
  if errorlevel 1 goto failed
)
if not exist "node_modules\electron\dist\electron.exe" (
  node node_modules\electron\install.js
  if errorlevel 1 goto failed
)
set "ELECTRON_RUN_AS_NODE="
start "" "node_modules\electron\dist\electron.exe" "."
exit /b
:failed
echo KosmoX setup failed. See local-core\README.md for requirements.
pause
exit /b 1
