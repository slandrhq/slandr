@echo off
rem Runs the development build on Windows, the way the Linux desktop entry
rem does: the instance from SLANDR_INSTANCE (slandr.app unless set), output
rem to %TEMP%\slandr-desktop.log. Also what a scheduled task runs to put the
rem window on the signed-in desktop when started over SSH.
setlocal
set "app=%~dp0.."
if "%SLANDR_INSTANCE%"=="" set "SLANDR_INSTANCE=https://slandr.app"
set ELECTRON_RUN_AS_NODE=
echo %DATE% %TIME% dev-launch.cmd instance %SLANDR_INSTANCE% args: %* >> "%TEMP%\slandr-dev-launch.log"
"%app%\node_modules\electron\dist\electron.exe" "%app%" %* >> "%TEMP%\slandr-desktop.log" 2>&1
