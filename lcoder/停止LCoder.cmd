@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0scripts\launch-entry.ps1" -Action Stop
exit /b %ERRORLEVEL%
