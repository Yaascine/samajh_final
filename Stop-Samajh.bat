@echo off
setlocal
title Stop Samajh
cd /d "%~dp0"
where py.exe >nul 2>nul
if not errorlevel 1 (
  py.exe -3 scripts\launcher.py --stop
) else (
  python.exe scripts\launcher.py --stop
)
if errorlevel 1 pause
