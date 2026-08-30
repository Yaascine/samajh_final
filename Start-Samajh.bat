@echo off
setlocal
title Samajh
cd /d "%~dp0"

where py.exe >nul 2>nul
if not errorlevel 1 (
  py.exe -3 scripts\launcher.py
  set "SAMAJH_RESULT=%ERRORLEVEL%"
) else (
  where python.exe >nul 2>nul
  if errorlevel 1 (
    echo Python 3.11, 3.12, or 3.13 is required.
    echo Install it from https://python.org/downloads/ and run this file again.
    set "SAMAJH_RESULT=1"
  ) else (
    python.exe scripts\launcher.py
    set "SAMAJH_RESULT=%ERRORLEVEL%"
  )
)

if not "%SAMAJH_RESULT%"=="0" (
  echo.
  echo Samajh could not start. Read the message above, then try again.
  pause
)
exit /b %SAMAJH_RESULT%
