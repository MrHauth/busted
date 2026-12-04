@echo off
REM Rolling Thunder - local test server (Windows). Double-click to run.
cd /d "%~dp0"
set PORT=8080
set URL=http://localhost:%PORT%/index.html
where py >nul 2>nul && (set PY=py -3) || (where python >nul 2>nul && (set PY=python) || (set PY=))
if "%PY%"=="" goto nopy
start "" "%URL%"
echo Rolling Thunder running at %URL%  (close this window to stop)
%PY% -m http.server %PORT% --bind 127.0.0.1
goto :eof
:nopy
where npx >nul 2>nul || goto none
start "" "%URL%"
npx --yes http-server -p %PORT% -a 127.0.0.1 -c-1 .
goto :eof
:none
echo Python 3 is required: https://www.python.org/downloads/  (tick "Add to PATH" when installing)
pause
