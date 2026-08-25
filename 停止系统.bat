@echo off
chcp 65001 >nul
setlocal enabledelayedexpansion
REM ========================================
REM Web3D 平台停止脚本
REM 自动检测并停止 uvicorn/python 后端、前端 Vite、Node 转换服务
REM ========================================

set "ROOT=%~dp0"

echo.
echo ========================================
echo   Web3D 平台停止程序
echo ========================================
echo.

REM --- 按端口精准杀进程（先杀端口，避免误伤 IDE） ---
for %%p in (8000 3001 5173 8080 8081) do (
    for /f "skip=1 tokens=5" %%a in ('netstat -ano ^| findstr /c:":%%p "') do (
        echo [端口 %%p] 正在停止 PID %%a ...
        taskkill /f /pid %%a >nul 2>&1
    )
)

REM --- 兜底：杀掉所有命令行包含 uvicorn 的 python.exe 进程 ---
echo.
echo [进程扫描] 查找残留 uvicorn 进程...
for /f "skip=1 tokens=2 delims=," %%a in ('wmic process where "commandline like '%%uvicorn%%'" get processid^,commandline /format:csv ^| findstr /i python') do (
    echo   - 停止 uvicorn PID %%a
    taskkill /f /pid %%a >nul 2>&1
)

REM --- 停止前端 Vite 窗口标题 ---
taskkill /FI "WINDOWTITLE eq Web3D Frontend*" /T /F >nul 2>&1

echo.
echo ========================================
echo   Web3D 平台已停止
echo ========================================
echo.

pause
