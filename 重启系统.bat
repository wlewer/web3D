@echo off
chcp 936 >nul
setlocal enabledelayedexpansion
REM ========================================
REM Web3D 平台快速重启脚本
REM 停止所有相关进程后重新启动后端 + 前端
REM ========================================

set "ROOT=%~dp0"

echo.
echo ========================================
echo   Web3D 平台快速重启
echo ========================================
echo.
echo [1/2] 正在停止现有服务...

REM --- 按端口杀进程 ---
for %%p in (8000 3001 5173 8080 8081) do (
    for /f "skip=1 tokens=5" %%a in ('netstat -ano ^| findstr /c:":%%p "') do (
        echo   - 端口 %%p PID %%a
        taskkill /f /pid %%a >nul 2>&1
    )
)

REM --- 兜底：杀掉所有 uvicorn 相关 python 进程 ---
for /f "skip=1 tokens=2 delims=," %%a in ('wmic process where "commandline like '%%uvicorn%%'" get processid^,commandline /format:csv ^| findstr /i python') do (
    echo   - uvicorn PID %%a
    taskkill /f /pid %%a >nul 2>&1
)

timeout /t 2 /nobreak >nul

echo.
echo [2/2] 正在启动服务...
echo   - 后端: 调用「启动本地开发.bat」
call "%ROOT%启动本地开发.bat"

echo.
echo [OK] 重启完成
pause
