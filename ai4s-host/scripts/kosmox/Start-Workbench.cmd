@echo off
setlocal
set "DESKTOP_EXE=%~dp0..\..\target\kosmox-steps-v1\debug\ai4s-workbench.exe"
if not exist "%DESKTOP_EXE%" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Build-Desktop.ps1"
  if errorlevel 1 goto failed
)
if not defined KOSMOX_PYTHON if not exist "%~dp0..\..\runtime\kosmox\.venv-0.1.10\.kosmox-ready" (
  powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0Install-Core.ps1"
  if errorlevel 1 goto failed
)
if not defined KOSMOX_PYTHON set "KOSMOX_PYTHON=%~dp0..\..\runtime\kosmox\.venv-0.1.10\Scripts\python.exe"
start "" /D "%~dp0..\..\target\kosmox-steps-v1\debug" "%DESKTOP_EXE%"
exit /b
:failed
echo Could not prepare the KosmoX desktop. See the build instructions in README.md.
pause
exit /b 1
