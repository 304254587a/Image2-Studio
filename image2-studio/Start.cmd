@echo off
setlocal
cd /d "%~dp0"
where.exe node.exe >nul 2>nul
if errorlevel 1 (
 echo Node.js 22.16+ is required. https://nodejs.org/
 pause
 exit /b 1
)
node.exe -e "const [a,b]=process.versions.node.split('.').map(Number);process.exit(a>22||(a===22&&b>=16)?0:1)"
if errorlevel 1 (
 echo Please update Node.js to 22.16 or newer.
 pause
 exit /b 1
)
if /i "%~1"=="--no-open" (
 node.exe scripts\studio.mjs --no-open
) else (
 node.exe scripts\studio.mjs --open
)
if errorlevel 1 (pause & exit /b 1)
