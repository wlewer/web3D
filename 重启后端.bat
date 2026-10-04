@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
REM ========================================
REM Web3D 后端快速重启脚本
REM 自动停止占用 8000 端口的所有进程，并用 .venv312 重新启动后端
REM ========================================

set "ROOT=%~dp0"

echo.
echo ========================================
echo   Web3D 后端快速重启
echo ========================================
echo.

REM --- 停止占用 8000 的进程 ---
echo [1/3] 正在停止占用 8000 端口的进程...
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%tests\clean-port.ps1" -Port 8000
if errorlevel 1 (
    echo   仍有进程占用 8000,尝试强制结束...
    for /f "tokens=5" %%a in ('netstat -ano ^| findstr /c:":8000" ^| findstr /c:"LISTENING"') do (
        taskkill /f /pid %%a >nul 2>&1
    )
    timeout /t 2 /nobreak >nul
)

REM --- 兜底：杀掉所有 uvicorn 相关 python 进程 ---
echo [2/3] 正在扫描残留 uvicorn 进程...
for /f "skip=1 tokens=2 delims=," %%a in ('wmic process where "commandline like '%%uvicorn%%'" get processid^,commandline /format:csv ^| findstr /i python') do (
    echo   - 停止 PID %%a
    taskkill /f /pid %%a >nul 2>&1
)

REM ★ 启动前体检(与「启动本地开发.bat」同逻辑):kill 后 socket 可能残留在 TIME_WAIT,
REM   此时 bind 会报 winerror 10048 —— 等待可自愈,监听占用则直接报错。
set PORT_TRY=0
:PORT_RETRY_CHECK
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%tests\clean-port.ps1" -Port 8000 -CheckOnly
if errorlevel 1 (
    echo.
    echo   [错误] 端口 8000 仍被进程监听占用,无法启动。
    echo   请用任务管理器结束占用 8000 的进程后重试。
    pause
    exit /b 1
)
if not errorlevel 2 goto :PORT_CHECK_OK
set /a PORT_TRY+=1
if !PORT_TRY! lss 4 (
    echo   TIME_WAIT 残留,5 秒后重试 (!PORT_TRY!/3)...
    timeout /t 5 /nobreak >nul
    goto :PORT_RETRY_CHECK
)
:PORT_CHECK_OK
timeout /t 2 /nobreak >nul

REM --- 启动后端 ---
echo [3/3] 正在用 .venv312 启动后端...
if not exist "%ROOT%.venv312\Scripts\python.exe" (
    echo [错误] 未找到 .venv312，请先运行「启动本地开发.bat」
    pause
    exit /b 1
)

start "Web3D Backend API" cmd /k "cd /d %ROOT%backend && %ROOT%.venv312\Scripts\python.exe -m uvicorn app.main:app --host 0.0.0.0 --port 8000"

echo.
echo ✅ 后端正在启动，新窗口会显示日志。
echo    可访问 http://localhost:8000/health 验证。
echo.

pause
