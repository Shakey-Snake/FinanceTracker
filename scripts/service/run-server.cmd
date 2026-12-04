@echo off
rem Started at boot by the "Finance Tracker" scheduled task (see service.ps1). Runs the built app
rem in production mode, appends its output to data\logs\server.log, and restarts it if it crashes.
rem
rem   %1  full path to node.exe (found when the task was installed)
setlocal
cd /d "%~dp0..\.."
if not exist data\logs mkdir data\logs
set "LOG=data\logs\server.log"
set NODE_ENV=production

:run
rem Keep the log from growing forever: past 10 MB, start a new one (one old copy is kept).
if exist "%LOG%" for %%F in ("%LOG%") do if %%~zF GTR 10485760 move /y "%LOG%" "%LOG%.1" >nul
echo [%date% %time%] starting server>> "%LOG%"
"%~1" --enable-source-maps apps\server\dist\index.js >> "%LOG%" 2>&1
set "CODE=%ERRORLEVEL%"
rem Exit code 0 is a deliberate shutdown: stay stopped.
if "%CODE%"=="0" (
  echo [%date% %time%] server stopped>> "%LOG%"
  exit /b 0
)
echo [%date% %time%] server exited with code %CODE%; restarting in 10 seconds>> "%LOG%"
rem (timeout.exe needs a console, which a background task doesn't have.)
ping -n 11 127.0.0.1 >nul
goto run
