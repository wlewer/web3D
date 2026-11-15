@echo off
chcp 936 >nul
REM ========================================
REM Web3D 平台本地开发启动脚本(单终端模式)
REM 仅包含:后端API + 前端展示(无Docker)
REM
REM Python 环境规范:
REM 唯一标准路径: C:\Users\boston\AppData\Local\Programs\Python\Python312
REM 虚拟环境: .venv312 (由此版本创建)
REM 禁止混用其他 Python 版本!
REM ========================================

setlocal enabledelayedexpansion

set "ROOT=%~dp0"

echo.
echo ========================================
echo   Web3D 本地开发环境启动
echo ========================================
echo.

REM --- 第一步:Python 自动探测(统一标准路径) ---
echo [1/5] 检查Python环境...
set PYTHON_CMD=

REM 唯一标准 Python 安装路径(Python 3.12.10)
REM 注意: D:\Program Files\Python-3.12.13 是源码目录(无python.exe),不是安装目录!
if exist "C:\Users\boston\AppData\Local\Programs\Python\Python312\python.exe" (
    set PYTHON_CMD="C:\Users\boston\AppData\Local\Programs\Python\Python312\python.exe"
    goto :PYTHON_FOUND
)

REM Fallback: 尝试其他可能位置
echo [!]  标准路径不存在，尝试备用路径...
if exist "D:\Program Files\Python-3.12.13\python.exe" set PYTHON_CMD="D:\Program Files\Python-3.12.13\python.exe"
if exist "D:\Program Files\Python312\python.exe" set PYTHON_CMD="D:\Program Files\Python312\python.exe"
if exist "C:\Program Files\Python312\python.exe" set PYTHON_CMD="C:\Program Files\Python312\python.exe"

REM 如果硬编码路径都不存在,尝试从 PATH 寻找
if "%PYTHON_CMD%"=="" (
    where python >nul 2>&1
    if !errorlevel! equ 0 (
        for /f "delims=" %%a in ('where python') do (
            echo %%a | findstr /i "Python38" >nul
            if !errorlevel! neq 0 (
                set PYTHON_CMD="%%a"
                goto :PYTHON_FOUND
            )
        )
    )
)

:PATH_FALLBACK
if "%PYTHON_CMD%"=="" (
    where py >nul 2>&1
    if !errorlevel! equ 0 (
        set PYTHON_CMD=py -3
        echo [i]  使用 py launcher (自动选择 Python 3)
    )
)

:PYTHON_FOUND
if "%PYTHON_CMD%"=="" (
    echo [X] 未找到 Python！请安装 Python 3.12 到 C:\Users\boston\AppData\Local\Programs\Python\Python312
    echo    下载地址: https://www.python.org/downloads/
    pause
    exit /b 1
)
echo [OK] Python: %PYTHON_CMD%

REM --- 检查并创建虚拟环境 ---
cd /d "%ROOT%backend"
if not exist "%ROOT%.venv312\Scripts\python.exe" (
    echo [!]  虚拟环境不存在，正在创建...
    %PYTHON_CMD% -m venv "%ROOT%.venv312"
    if !errorlevel! neq 0 (
        echo [X] 虚拟环境创建失败
        pause
        exit /b 1
    )
    echo [OK] 虚拟环境创建成功

    echo [..] 安装Python依赖（首次运行可能需要几分钟）...
    "%ROOT%.venv312\Scripts\pip" install -r "%ROOT%backend\requirements.txt"
    if !errorlevel! neq 0 (
        echo [X] 依赖安装失败
        pause
        exit /b 1
    )
    echo [OK] 依赖安装完成
) else (
    echo [OK] Python虚拟环境已存在 (.venv312)
)

REM --- 检查端口并清理(增强版:强制杀除旧 uvicorn + node 进程) ---
echo.
echo [2/5] 检查端口占用...

:PORT_CLEANUP
REM 按端口精准杀除旧进程(只杀占用目标端口的进程,绝误杀其他 python.exe)
REM 不杀系统级 python.exe(需管理员权限且会误伤 IDE/工具),仅清本用户会话内的目标进程
REM 覆盖全部受管端口: 8000(后端) 3001(转换) 5173(前端) 8090(手机预览)
REM 启动时统一清理 + 二次确认,可自愈"上一次直接关窗口导致进程泄漏"的问题

REM 端口清理辅助:用 PowerShell 循环杀净,直到端口完全释放(杜绝「双 uvicorn 抢同一端口」)
REM ★ 2026-08-19 增强:taskkill 单次可能漏杀(TIME_WAIT/异步退出),改用 PowerShell 循环:
REM   反复 Get-NetTCPConnection -LocalPort 查到占用 PID → Stop-Process,直到端口无监听。
REM   PowerShell 比 cmd 的 for+findstr 更可靠,且能处理多进程占用同一端口。
REM ★ 端口清理统一走 tests\clean-port.ps1 ，单端口循环杀净,直到端口释放,杜绝双 uvicorn 抢端口
REM   历史教训:曾在内联 PowerShell 用反斜杠转义双引号,被 bat 误判为字符串提前闭合;且注释含右括号时
REM   也会被当成代码块结束,致命语法错误,双击闪退。故统一改用 -File 调独立 .ps1,且注释不放 ASCII 括号。
set "PORTS=8000 3001 5173 8090"
for %%p in (%PORTS%) do (
    powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%tests\clean-port.ps1" -Port %%p
    timeout /t 1 /nobreak >nul
)

REM --- 启动 Python 后端 ---
echo.
echo [3/5] 启动 Python 后端API服务...
cd /d "%ROOT%backend"
if not exist "%ROOT%backend\logs" mkdir "%ROOT%backend\logs"

REM ★ 启动前置体检(2026-09-26 修 8000 端口 10048 竞态):
REM   kill 旧 uvicorn 后 socket 会先进入 TIME_WAIT(无进程但占端口),此时拉起新进程会
REM   报 winerror 10048,而该错误在 uvicorn 日志里晚于「Application startup complete」
REM   出现,旧版脚本只提示「启动超过 15 秒」= 误导。这里体检 + 短暂重试自愈。
set PORT_OK=0
set PORT_TRY=0
:PORT_CHECK_LOOP
powershell -NoProfile -ExecutionPolicy Bypass -File "%ROOT%tests\clean-port.ps1" -Port 8000 -CheckOnly
if !errorlevel! equ 1 goto :PORT_BLOCKED
if !errorlevel! equ 0 (
    set PORT_OK=1
    goto :PORT_CHECK_DONE
)
set /a PORT_TRY+=1
if !PORT_TRY! lss 4 (
    echo    端口 8000 仍有 TIME_WAIT 残留,5 秒后重试 (!PORT_TRY!/3)...
    timeout /t 5 /nobreak >nul
    goto :PORT_CHECK_LOOP
)
echo [X] 后端端口 8000 不可用,已放弃启动。
echo    原因: 端口 8000 仍有残余连接(TIME_WAIT,约 60 秒自然释放)。
echo    处理: 等待 60 秒后重跑本脚本,或先执行「重启后端.bat」。
echo    若常年冲突,请检查是否有外部程序占用 8000(如 Docker / 其它 Python 服务)。
pause >nul
exit /b 1
:PORT_BLOCKED
echo [X] 后端端口 8000 已被其它进程监听占用,无法启动(重试不会解决)。
echo    请用任务管理器结束占用 8000 的进程,或执行「重启后端.bat」。
pause >nul
exit /b 1
:PORT_CHECK_DONE
if !PORT_OK! equ 1 echo [OK] 端口 8000 可用,准备拉起后端

start /b "" "%ROOT%.venv312\Scripts\python.exe" -m uvicorn app.main:app --host 0.0.0.0 --port 8000 > "%ROOT%backend\logs\uvicorn.log" 2>&1
echo [i]  后端日志: backend\logs\uvicorn.log

REM 等待 Python 后端就绪
set BACKEND_WAIT=0
set BACKEND_FATAL=0
echo [..] 等待后端就绪 (最长 15 秒)...
:BACKEND_WAIT_LOOP
timeout /t 1 /nobreak >nul
set /a BACKEND_WAIT+=1
REM ★ 致命错误快速失败:bind 冲突/进程退出时不让用户干等满 15 秒,直接给结论
findstr /c:"10048" /c:"Application shutdown complete" /c:"Traceback" "%ROOT%backend\logs\uvicorn.log" >nul 2>&1
if !errorlevel! equ 0 set BACKEND_FATAL=1
>nul 2>&1 curl -s http://localhost:8000/health
if !BACKEND_FATAL! equ 1 goto :BACKEND_FAILED
if !errorlevel! neq 0 (
    if !BACKEND_WAIT! lss 15 goto :BACKEND_WAIT_LOOP
)
REM ★ 超时兜底(2026-09-26):原逻辑超时后直接落到下方打印「后端就绪」= 假成功。
REM   后端 /health 长期无响应却报就绪,会让用户以为服务可用而白等。这里直接判失败退出。
if !BACKEND_WAIT! geq 15 goto :BACKEND_TIMEOUT
if !BACKEND_FATAL! equ 1 goto :BACKEND_FAILED
goto :BACKEND_READY
:BACKEND_TIMEOUT
echo [X] 后端 15 秒内未就绪 (http://localhost:8000/health 无响应)。
echo    关键错误如下(若为 10048 表示端口被占用,若为 Traceback 表示依赖缺失):
findstr /c:"10048" /c:"Traceback" /c:"Application shutdown complete" "%ROOT%backend\logs\uvicorn.log" 2>nul
echo    完整日志: backend\logs\uvicorn.log
pause >nul
exit /b 1
:BACKEND_FAILED
echo [X] 后端启动失败,关键错误如下:
findstr /c:"10048" /c:"Application shutdown complete" /c:"Traceback" "%ROOT%backend\logs\uvicorn.log" 2>nul
echo.
echo    常见原因: 端口 8000 被占用(bind 10048) / 依赖缺失(Traceback)。
echo    完整日志: backend\logs\uvicorn.log
pause >nul
exit /b 1
:BACKEND_READY
echo [OK] Python后端就绪 (http://localhost:8000)

REM --- 启动 Node.js 转换服务 ---
echo.
echo [4/5] 启动 Node.js 格式转换服务 (services/splat-convert-service)...
if not exist "%ROOT%services\splat-convert-service\node_modules" (
    echo [!]  Node.js 依赖未安装，正在安装...
    cd /d "%ROOT%services\splat-convert-service"
    call npm install
    if !errorlevel! neq 0 (
        echo [X] Node.js 依赖安装失败，跳过转换服务
        echo    模型格式转换功能不可用，其他服务不受影响
        goto :NODE_SKIP
    )
    echo [OK] Node.js 依赖安装完成
)
cd /d "%ROOT%services\splat-convert-service"
start /b "" node src/index.js > "%ROOT%backend\logs\node-service.log" 2>&1
echo [i]  Node.js 服务日志: backend\logs\node-service.log

REM 等待 Node.js 服务就绪
set NODE_WAIT=0
:NODE_WAIT_LOOP
timeout /t 1 /nobreak >nul
set /a NODE_WAIT+=1
>nul 2>&1 curl -s http://localhost:3001/api/health
if !errorlevel! neq 0 (
    if !NODE_WAIT! lss 10 goto :NODE_WAIT_LOOP
    echo [!]  Node.js 启动超时，检查日志: backend\logs\node-service.log
) else (
    echo [OK] Node.js 转换服务就绪 (http://localhost:3001)
)
:NODE_SKIP

REM --- 启动手机端静态预览服务(Capacitor www/,零依赖 node 静态服务器) ---
REM 注意: 端口用 8090 而非 8080,避开本地 Tomcat(历史上 8080 被 Tomcat 占用导致冲突)
echo.
echo 启动手机端静态预览服务 (mobile-apps/capacitor-app, 端口 8090)...
cd /d "%ROOT%mobile-apps\capacitor-app"
start /b "" node scripts/serve.mjs 8090 > "%ROOT%backend\logs\mobile-serve.log" 2>&1
echo [i]  手机端服务日志: backend\logs\mobile-serve.log
echo [OK] 手机端静态预览就绪 (http://localhost:8090)

REM --- 检查前端依赖(Monorepo hoist 模式:依赖统一在根 node_modules) ---
echo.
echo [5/5] 启动前端服务...
cd /d "%ROOT%src\web-frontend"
REM 关键:npm workspaces hoist 后,前端依赖在"根 node_modules",子目录不应有自己的 node_modules
REM 旧逻辑检测子目录 node_modules 缺失 -> 误触发本地 npm install -> 在子目录重建 node_modules(违规)
REM 新逻辑:检测"根 node_modules"是否存在 web-frontend 所需依赖(以 vite 为例)
REM 命中根依赖后,额外清理历史误建的 src/web-frontend/node_modules 缓存(仅含 vite/tsc 缓存,非真实依赖)
if not exist "%ROOT%node_modules\vite" (
    echo [!]  根依赖未安装（Monorepo hoist），正在根目录安装...
    cd /d "%ROOT%"
    call npm install
    if !errorlevel! neq 0 (
        echo [X] 根依赖安装失败
        pause
        exit /b 1
    )
    echo [OK] 根依赖安装完成
    cd /d "%ROOT%src\web-frontend"
) else (
    echo [OK] 前端依赖已通过根 node_modules 提供（hoist 模式，跳过子目录 install）
    if exist "%ROOT%src\web-frontend\node_modules" (
        echo    清理子目录误建 node_modules 缓存...
        rmdir /s /q "%ROOT%src\web-frontend\node_modules" 2>nul
    )
)

REM --- 启动前端(单窗口前台运行) ---
echo.
echo ============================================================
echo   [WEB] Frontend: http://localhost:5173
echo   [用户] Admin:    http://localhost:5173/admin/login  (admin / Admin123456)
echo   [工具] Backend:  http://localhost:8000
echo   [模块] SplatSrv: http://localhost:3001
echo   [手机] Mobile:   http://localhost:8090  (手机端静态预览 / 真机填本机局域网IP:8090)
echo ============================================================
echo.

REM 前端前台运行(vite 接管本窗口终端输出,上方地址可上滚查看)
call npm run dev

REM --- 前端停止后(Ctrl+C),清理所有后台服务 ---
echo.
echo 正在停止后台服务...
for /f "skip=4 tokens=5" %%a in ('netstat -ano ^| findstr /c:":8000 "') do (
    taskkill /f /pid %%a >nul 2>&1
)
for /f "skip=4 tokens=5" %%a in ('netstat -ano ^| findstr /c:":3001 "') do (
    taskkill /f /pid %%a >nul 2>&1
)
for /f "skip=4 tokens=5" %%a in ('netstat -ano ^| findstr /c:":8090 "') do (
    taskkill /f /pid %%a >nul 2>&1
)
echo [OK] 所有服务已停止
echo.
echo [OK] 所有服务已停止
echo.

pause
