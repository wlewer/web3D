@echo off
chcp 65001 >nul
REM ========================================
REM Web3D 平台本地开发启动脚本（单终端模式）
REM 仅包含：后端API + 前端展示（无Docker）
REM ========================================

setlocal enabledelayedexpansion

set "ROOT=%~dp0"

echo.
echo ========================================
echo   Web3D 本地开发环境启动
echo ========================================
echo.

REM ─── 第一步：Python 自动探测 ───
echo [1/5] 检查Python环境...
set PYTHON_CMD=

REM 尝试多个可能的 Python 路径
if exist "D:\Program Files\Python-3.12.13\python.exe" set PYTHON_CMD="D:\Program Files\Python-3.12.13\python.exe"
if exist "D:\Program Files\Python312\python.exe" set PYTHON_CMD="D:\Program Files\Python312\python.exe"
if exist "C:\Program Files\Python312\python.exe" set PYTHON_CMD="C:\Program Files\Python312\python.exe"

REM 如果硬编码路径都不存在，尝试从 PATH 寻找
if "%PYTHON_CMD%"=="" (
    where python >nul 2>&1
    if !errorlevel! equ 0 (
        for /f "delims=" %%a in ('where python') do (
            set PYTHON_CMD="%%a"
            goto :PYTHON_FOUND
        )
    )
)

:PATH_FALLBACK
if "%PYTHON_CMD%"=="" (
    where py >nul 2>&1
    if !errorlevel! equ 0 (
        set PYTHON_CMD=py -3
        echo ℹ️  使用 py launcher (自动选择 Python 3)
    )
)

:PYTHON_FOUND
if "%PYTHON_CMD%"=="" (
    echo ❌ 未找到 Python！请安装 Python 3.12
    echo    下载地址: https://www.python.org/downloads/
    pause
    exit /b 1
)
echo ✅ Python: %PYTHON_CMD%

REM ─── 检查并创建虚拟环境 ───
cd /d "%ROOT%backend"
if not exist "%ROOT%.venv312\Scripts\python.exe" (
    echo ⚠️  虚拟环境不存在，正在创建...
    %PYTHON_CMD% -m venv "%ROOT%.venv312"
    if !errorlevel! neq 0 (
        echo ❌ 虚拟环境创建失败
        pause
        exit /b 1
    )
    echo ✅ 虚拟环境创建成功

    echo ⏳ 安装Python依赖（首次运行可能需要几分钟）...
    "%ROOT%.venv312\Scripts\pip" install -r "%ROOT%backend\requirements.txt"
    if !errorlevel! neq 0 (
        echo ❌ 依赖安装失败
        pause
        exit /b 1
    )
    echo ✅ 依赖安装完成
) else (
    echo ✅ Python虚拟环境已存在
)

REM ─── 检查端口并清理（增强版：强制杀除旧 uvicorn + node 进程） ───
echo.
echo [2/5] 检查端口占用...

:PORT_CLEANUP
REM 杀除所有已有的 uvicorn 进程（防止 --reload 子进程残留）
taskkill /f /im python.exe 2>nul | findstr /i "成功" >nul && echo ✅ 已清理残留 Python 进程
timeout /t 1 /nobreak >nul

REM 检测端口 8000
set PORT8000_CLEARED=0
for /f "skip=4 tokens=5" %%a in ('netstat -ano ^| findstr /c:":8000 "') do (
    echo ⚠️  端口 8000 被 PID %%a 占用，正在释放...
    taskkill /f /pid %%a >nul 2>&1
    set PORT8000_CLEARED=1
)
REM 第二次检测确保已释放（某些进程需要时间退出）
if !PORT8000_CLEARED! equ 1 (
    timeout /t 2 /nobreak >nul
    for /f "skip=4 tokens=5" %%a in ('netstat -ano ^| findstr /c:":8000 "') do (
        echo ⚠️  端口 8000 仍被 PID %%a 占用，再次强制杀除...
        taskkill /f /pid %%a >nul 2>&1
        timeout /t 1 /nobreak >nul
    )
)

REM 检测端口 3001（Node.js 转换服务）
for /f "skip=4 tokens=5" %%a in ('netstat -ano ^| findstr /c:":3001 "') do (
    echo ⚠️  端口 3001 被 PID %%a 占用，正在释放...
    taskkill /f /pid %%a >nul 2>&1
)

REM 检测端口 5173
for /f "skip=4 tokens=5" %%a in ('netstat -ano ^| findstr /c:":5173 "') do (
    echo ⚠️  端口 5173 被 PID %%a 占用，正在释放...
    taskkill /f /pid %%a >nul 2>&1
)

REM ─── 启动 Python 后端 ───
echo.
echo [3/5] 启动 Python 后端API服务...
cd /d "%ROOT%backend"
start /b "" "%ROOT%.venv312\Scripts\python.exe" -m uvicorn app.main:app --host 0.0.0.0 --port 8000 > "%ROOT%backend\uvicorn.log" 2>&1
echo ℹ️  后端日志: backend\uvicorn.log

REM 等待 Python 后端就绪
set BACKEND_WAIT=0
:BACKEND_WAIT_LOOP
timeout /t 1 /nobreak >nul
set /a BACKEND_WAIT+=1
>nul 2>&1 curl -s http://localhost:8000/health
if !errorlevel! neq 0 (
    if !BACKEND_WAIT! lss 15 goto :BACKEND_WAIT_LOOP
    echo ⚠️  后端启动超过 15 秒，检查日志: backend\uvicorn.log
    type "%ROOT%backend\uvicorn.log" 2>nul
    echo.
    echo    按任意键继续启动...
    pause >nul
)
echo ✅ Python后端就绪 (http://localhost:8000)

REM ─── 启动 Node.js 转换服务 ───
echo.
echo [4/5] 启动 Node.js 格式转换服务...
if not exist "%ROOT%backend-node\node_modules" (
    echo ⚠️  Node.js 依赖未安装，正在安装...
    cd /d "%ROOT%backend-node"
    call npm install
    if !errorlevel! neq 0 (
        echo ❌ Node.js 依赖安装失败，跳过转换服务
        echo    模型格式转换功能不可用，其他服务不受影响
        goto :NODE_SKIP
    )
    echo ✅ Node.js 依赖安装完成
)
cd /d "%ROOT%backend-node"
start /b "" node src/index.js > "%ROOT%backend-node\service.log" 2>&1
echo ℹ️  Node.js 服务日志: backend-node\service.log

REM 等待 Node.js 服务就绪
set NODE_WAIT=0
:NODE_WAIT_LOOP
timeout /t 1 /nobreak >nul
set /a NODE_WAIT+=1
>nul 2>&1 curl -s http://localhost:3001/api/health
if !errorlevel! neq 0 (
    if !NODE_WAIT! lss 10 goto :NODE_WAIT_LOOP
    echo ⚠️  Node.js 启动超时，检查日志: backend-node\service.log
) else (
    echo ✅ Node.js 转换服务就绪 (http://localhost:3001)
)
:NODE_SKIP

REM ─── 检查前端依赖 ───
echo.
echo [5/5] 启动前端服务...
cd /d "%ROOT%src\web-frontend"
if not exist "node_modules" (
    echo ⚠️  前端依赖未安装，正在安装...
    call npm install
    if !errorlevel! neq 0 (
        echo ❌ 前端依赖安装失败
        pause
        exit /b 1
    )
    echo ✅ 前端依赖安装完成
)

REM ─── 启动前端（前台运行，Ctrl+C 停止后自动清理后端） ───
echo.
echo ========================================
echo   => Frontend:  http://localhost:5173
echo   => Backend:   http://localhost:8000
echo   => SplatSrv:  http://localhost:3001  (格式转换)
echo   => Admin:     http://localhost:5173/admin/login
echo.
echo   => Account:   admin / Admin123456
echo.
echo   => Press Ctrl+C to stop all services
echo ========================================
echo.

call npm run dev

REM ─── 前端停止后，清理所有后台服务 ───
echo.
echo 正在停止后台服务...
for /f "skip=4 tokens=5" %%a in ('netstat -ano ^| findstr /c:":8000 "') do (
    taskkill /f /pid %%a >nul 2>&1
)
for /f "skip=4 tokens=5" %%a in ('netstat -ano ^| findstr /c:":3001 "') do (
    taskkill /f /pid %%a >nul 2>&1
)
echo ✅ 所有服务已停止
echo.

pause
