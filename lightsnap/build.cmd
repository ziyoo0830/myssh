@echo off
rem Builds LightSnap.exe from src\*.cs using the C# compiler shipped with Windows.
rem No SDK, no NuGet, no network access required.
setlocal
set ROOT=%~dp0
set OUT=%ROOT%dist
set CSC=%WINDIR%\Microsoft.NET\Framework64\v4.0.30319\csc.exe

if not exist "%CSC%" (
    echo [error] C# compiler not found: %CSC%
    echo         Install .NET Framework 4.x or edit CSC in this script.
    exit /b 1
)

if not exist "%OUT%" mkdir "%OUT%"

echo Compiling LightSnap...
"%CSC%" /nologo /target:winexe /platform:anycpu /optimize+ ^
    "/out:%OUT%\LightSnap.exe" ^
    /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll ^
    "%ROOT%src\*.cs"

if errorlevel 1 (
    echo [error] build failed
    exit /b 1
)

echo.
echo Built: %OUT%\LightSnap.exe
echo Double-click it to start; it lives in the system tray.
exit /b 0
