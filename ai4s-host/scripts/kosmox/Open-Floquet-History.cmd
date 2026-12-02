@echo off
setlocal
set "KX_HISTORY=%~dp0..\..\target\floquet-profile.txt"
if not exist "%KX_HISTORY%" (
  echo Run the Floquet historical desktop check first.
  exit /b 1
)
set /p KOSMOX_FUSION_PROFILE=<"%KX_HISTORY%"
if not exist "%KOSMOX_FUSION_PROFILE%\." exit /b 1
call "%~dp0Open-Canvas-Desktop.cmd"
