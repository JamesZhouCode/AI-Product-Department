@echo off
REM One-click dev launcher: opens backend (8787) and frontend (5173) in separate windows.
REM Keep the two windows open while using the project; closing a window stops that service.
setlocal
set ROOT=%~dp0

start "atlas-data :8787" cmd /k "cd /d %ROOT%agent && python service.py"
start "vite :5173" cmd /k "cd /d %ROOT%frontend && node node_modules\vite\bin\vite.js --port 5173 --strictPort"

echo Backend  http://127.0.0.1:8787
echo Frontend http://localhost:5173
endlocal
