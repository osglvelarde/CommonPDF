@echo off
setlocal
set "DIR=%~dp0"
if exist "%DIR%verapdf.exe" (
  "%DIR%verapdf.exe" %*
  exit /b %ERRORLEVEL%
)
if exist "%DIR%bin\verapdf.exe" (
  "%DIR%bin\verapdf.exe" %*
  exit /b %ERRORLEVEL%
)
echo ERROR: verapdf.exe not found >&2
exit /b 1
