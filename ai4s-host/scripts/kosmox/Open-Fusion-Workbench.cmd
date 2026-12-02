@echo off
setlocal
if exist "%~dp0..\..\target\kosmox-structured-desktop\debug\ai4s-workbench.exe" (
  call "%~dp0Open-Canvas-Desktop.cmd" %*
  exit /b
)
if exist "%~dp0..\..\target\kosmox-canvas-session-fix\debug\ai4s-workbench.exe" (
  call "%~dp0Open-Canvas-Session-Fix.cmd" %*
  exit /b
)
set "KX_FUSION_EXE=%~dp0..\..\target\kosmox-fusion-v1\debug\ai4s-workbench.exe"
if not exist "%KX_FUSION_EXE%" (
  echo Build the KosmoX fusion preview using Build-Desktop.ps1 -FusionPreview first.
  exit /b 1
)
if not defined KOSMOX_FUSION_PROFILE if not "%~1"=="--empty" if exist "%~dp0..\..\target\kosmox-fusion-v1\sample-profile.txt" set /p KOSMOX_FUSION_PROFILE=<"%~dp0..\..\target\kosmox-fusion-v1\sample-profile.txt"
if not defined KOSMOX_FUSION_PROFILE set "KOSMOX_FUSION_PROFILE=%LOCALAPPDATA%\KosmoX-Fusion-Preview"
set "KOSMOX_DESKTOP_PROFILE=%KOSMOX_FUSION_PROFILE%"
set "WEBVIEW2_USER_DATA_FOLDER=%KOSMOX_FUSION_PROFILE%\webview"
set "KOSMOX_PYTHON=%~dp0..\..\runtime\kosmox\.venv-0.1.10\Scripts\python.exe"
set "PATH=%~dp0..\..\runtime\kosmox\.venv-0.1.10\Scripts;%PATH%"
start "" /D "%~dp0..\..\target\kosmox-fusion-v1\debug" "%KX_FUSION_EXE%"
