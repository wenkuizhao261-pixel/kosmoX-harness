@echo off
setlocal
set "KX_CANVAS_DIR=%~dp0..\..\target\kosmox-workspace-continuity\debug"
set "KX_CANVAS_EXE=%KX_CANVAS_DIR%\ai4s-workbench.exe"
if not exist "%KX_CANVAS_EXE%" (
  echo Build the project canvas edition with Build-Desktop.ps1 -WorkspaceContinuity first.
  pause
  exit /b 1
)
if not defined KOSMOX_DESKTOP_PROFILE set "KOSMOX_DESKTOP_PROFILE=%LOCALAPPDATA%\KosmoX-Work-State"
if not defined WEBVIEW2_USER_DATA_FOLDER set "WEBVIEW2_USER_DATA_FOLDER=%KOSMOX_DESKTOP_PROFILE%\research-workspace-webview"
set "KOSMOX_PYTHON=%~dp0..\..\runtime\kosmox\.venv-0.1.8\Scripts\python.exe"
set "PATH=%~dp0..\..\runtime\kosmox\.venv-0.1.8\Scripts;%PATH%"
start "" /D "%KX_CANVAS_DIR%" "%KX_CANVAS_EXE%"
