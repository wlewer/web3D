@echo off
REM ============================================================
REM Web3D backend unified launcher (single correct entry)
REM 1. Auto-kill old process on port 8000 (precise by port)
REM 2. Start uvicorn with project venv .venv312 (independent hidden process)
REM Usage: scripts\start-backend.bat   (double-click in cmd, or call from cmd)
REM ============================================================
set "ROOT=%~dp0..\\"
set "PYTHON=%ROOT%.venv312\Scripts\python.exe"
set "BACKEND=%ROOT%backend"

echo [1/2] cleaning old uvicorn process on port 8000 ...
call "%~dp0kill-uvicorn.bat"
ping -n 2 127.0.0.1 >nul

echo [2/2] starting backend with project venv (port 8000) ...
if not exist "%PYTHON%" (
    echo [ERROR] venv not found, please create .venv312 first
    exit /b 1
)
powershell -NoProfile -Command "Start-Process -WindowStyle Hidden -FilePath '%PYTHON%' -ArgumentList '-m','uvicorn','app.main:app','--host','0.0.0.0','--port','8000' -WorkingDirectory '%BACKEND%'"
echo done. verify at http://localhost:8000/health
