@echo off
rem ============================================================
rem  Stop the ETF main-fund flow monitor.
rem  Real work is in stop.ps1 (pid file first, then a monitor.py sweep).
rem ============================================================
setlocal
cd /d "%~dp0"
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0stop.ps1"
exit /b %ERRORLEVEL%
