@echo off
setlocal EnableExtensions
chcp 65001 >nul

rem Double-click entry for install.ps1. A git checkout installs from its
rem origin, so updates stay detectable; a downloaded zip installs the folder.
set "EXTRA=%*"
if not defined EXTRA if exist "%~dp0.git" set "EXTRA=-FromGit"

set "PS=powershell"
where pwsh >nul 2>nul && set "PS=pwsh"

if defined EXTRA (
  "%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" %EXTRA%
) else (
  "%PS%" -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1"
)

set "CODE=%ERRORLEVEL%"
echo.
if "%CODE%"=="0" (
  echo Done.
) else (
  echo Installation failed with exit code %CODE%. Read the messages above.
)
pause
exit /b %CODE%
