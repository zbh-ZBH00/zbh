@echo off
setlocal DisableDelayedExpansion
cd /d "%~dp0"
title Rail Assistant - 12306
where node.exe >nul 2>nul
if errorlevel 1 goto missing_node
node.exe scripts\launch.mjs %*
if errorlevel 1 goto failed
exit /b 0
:missing_node
echo Node.js 24 or newer is required. Please install it and try again.
:failed
echo.
echo Startup failed. Please keep this window open and check the error above.
echo See README.md for help.
pause
exit /b 1
