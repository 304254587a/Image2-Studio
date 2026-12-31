@echo off
setlocal
cd /d "%~dp0"
python -B build.py
if errorlevel 1 (
  echo Build failed. Check the message above.
  pause
  exit /b 1
)
echo Build complete. See dist.
pause
