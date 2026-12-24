@echo off
rem ============================================================
rem  ETF main-fund flow monitor (broad-index ETFs) - start
rem
rem  Usage:  start.cmd [extra_codes] [interval_seconds]
rem  Example: start.cmd                      -> all broad ETFs, 60s
rem           start.cmd "" 30                -> all broad ETFs, 30s
rem           start.cmd "512480,518880" 60   -> add semiconductor/gold
rem
rem  Quote the code list, otherwise cmd.exe splits it on the comma.
rem
rem  Why "start /b" is required here:
rem    If cmd waits for powershell.exe directly, PowerShell's job object is
rem    torn down when cmd exits, and the python child is killed with it
rem    (observed: process gone ~3s after launch). Launching powershell through
rem    "start /b" detaches it from cmd's job, so the monitor survives.
rem ============================================================
setlocal enabledelayedexpansion
cd /d "%~dp0"

set "WATCH=%~1"
set "INTERVAL=%~2"

if "%INTERVAL%"=="" (
  start "" /b powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" -Watch "%WATCH%"
) else (
  start "" /b powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" -Watch "%WATCH%" -Interval %INTERVAL%
)

rem Give the detached launcher time to write the pid file, then report status.
ping -n 8 127.0.0.1 >nul 2>nul
if exist "%~dp0data\monitor.pid" (
  set /p MPID=<"%~dp0data\monitor.pid"
  echo.
  echo   ETF monitor started. pid=!MPID!
  echo   Data dir : %~dp0data
  echo   Stop     : stop.cmd
  echo   Report   : python report.py --open
  echo.
) else (
  echo.
  echo   [WARN] pid file not found yet; check data\monitor.log
  echo.
)
exit /b 0
