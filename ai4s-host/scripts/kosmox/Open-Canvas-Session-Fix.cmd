@echo off
setlocal
if exist "%~dp0..\..\target\kosmox-structured-desktop\debug\ai4s-workbench.exe" (
  call "%~dp0Open-Canvas-Desktop.cmd" %*
  exit /b
)
set "KX_FIX_DIR=%~dp0..\..\target\kosmox-canvas-session-fix\debug"
if not exist "%KX_FIX_DIR%\ai4s-workbench.exe" (
  echo The KosmoX canvas session fix is not built in this checkout.
  exit /b 1
)
if not defined KOSMOX_FUSION_PROFILE if not "%~1"=="--empty" if exist "%~dp0..\..\target\kosmox-fusion-v1\sample-profile.txt" set /p KOSMOX_FUSION_PROFILE=<"%~dp0..\..\target\kosmox-fusion-v1\sample-profile.txt"
if not defined KOSMOX_FUSION_PROFILE set "KOSMOX_FUSION_PROFILE=%LOCALAPPDATA%\KosmoX-Fusion-Preview"
set "KOSMOX_DESKTOP_PROFILE=%KOSMOX_FUSION_PROFILE%"
set "WEBVIEW2_USER_DATA_FOLDER=%KOSMOX_FUSION_PROFILE%\webview"
set "KOSMOX_PYTHON=%~dp0..\..\runtime\kosmox\.venv-0.1.10\Scripts\python.exe"
set "PATH=%~dp0..\..\runtime\kosmox\.venv-0.1.10\Scripts;%PATH%"
powershell.exe -NoProfile -NonInteractive -Command "$app=Get-Process -Name 'ai4s-workbench' -ErrorAction SilentlyContinue; $original=[IO.Path]::GetFullPath((Join-Path $env:KX_FIX_DIR '..\..\kosmox-fusion-v1\debug\ai4s-workbench.exe')); if($app | Where-Object { $_.Path -eq $original }) { exit 10 }; exit 0"
if errorlevel 10 (
  echo Close the previous KosmoX fusion window, then open this shortcut to resume the same project.
  pause
  exit /b 10
)
start "" /D "%KX_FIX_DIR%" "%KX_FIX_DIR%\ai4s-workbench.exe"
