@echo off
setlocal
set "KX_CANVAS_DIR=%~dp0..\..\target\kosmox-structured-desktop\debug"
set "KX_CANVAS_EXE=%KX_CANVAS_DIR%\ai4s-workbench.exe"
if not exist "%KX_CANVAS_EXE%" (
  echo Build the KosmoX canvas desktop with Build-Desktop.ps1 -CanvasDesktop first.
  exit /b 1
)
if not defined KOSMOX_FUSION_PROFILE set "KOSMOX_FUSION_PROFILE=%LOCALAPPDATA%\KosmoX-Work-State"
set "KOSMOX_DESKTOP_PROFILE=%KOSMOX_FUSION_PROFILE%"
set "WEBVIEW2_USER_DATA_FOLDER=%KOSMOX_FUSION_PROFILE%\webview"
set "KOSMOX_PYTHON=%~dp0..\..\runtime\kosmox\.venv-0.1.10\Scripts\python.exe"
set "PATH=%~dp0..\..\runtime\kosmox\.venv-0.1.10\Scripts;%PATH%"
powershell.exe -NoProfile -NonInteractive -Command "$target=[IO.Path]::GetDirectoryName([IO.Path]::GetDirectoryName([IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($env:KX_CANVAS_EXE)))); $previous=@('kosmox-canvas-desktop','kosmox-canvas-session-fix','kosmox-fusion-v1') | ForEach-Object {Join-Path $target ($_+'\debug\ai4s-workbench.exe')}; if(Get-Process -Name 'ai4s-workbench' -ErrorAction SilentlyContinue | Where-Object {$previous -contains $_.Path}){exit 10}; exit 0"
if errorlevel 10 (
  echo Close your previous KosmoX preview window and open this shortcut again to continue in the same projects.
  pause
  exit /b 10
)
start "" /D "%KX_CANVAS_DIR%" "%KX_CANVAS_EXE%"
