@echo off
rem One-time setup for the headless credit fetcher.
rem
rem Opens the dedicated automation browser (its own user-data-dir, so it never
rem collides with your daily Edge) on the SenseNova console. Log in to ONE account
rem per Edge profile inside the window, let Edge save the password, then close it.
rem After that scripts\fetch-credits.mjs reads the same profiles headless, with no
rem window at all.
rem
rem Usage:
rem   scripts\edge-auto-setup.cmd              -> Default profile
rem   scripts\edge-auto-setup.cmd "Profile 1"  -> second account profile
setlocal
set "PROFILE=%~1"
if "%PROFILE%"=="" set "PROFILE=Default"
set "EDGE=C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
if not exist "%EDGE%" set "EDGE=C:\Program Files\Microsoft\Edge\Application\msedge.exe"
set "DIR=%LOCALAPPDATA%\dsh-edge-auto"
if not exist "%DIR%" mkdir "%DIR%"
echo Opening automation browser, profile "%PROFILE%".
echo Log in to the account that should belong to this profile, then close the window.
start "" "%EDGE%" --user-data-dir="%DIR%" --profile-directory="%PROFILE%" --no-first-run --no-default-browser-check "https://platform.sensenova.cn/console"
