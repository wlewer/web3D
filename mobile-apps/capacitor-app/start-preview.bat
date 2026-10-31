@echo off
chcp 65001 >nul 2>&1
setlocal EnableDelayedExpansion

:: ============================================================
::  Web3D 手机端 H5 预览启动脚本（含平台 CDN 代理，可真测「模型抓取」）
::  用法：双击本文件 → 启动服务并自动打开浏览器
::  默认端口：8099（可用 H5PORT=xxxx 或 MOBILE_PORT=xxxx 覆盖）
::  停止：关闭窗口 或 Ctrl+C
::  打开后务必带 ?devproxy=1（让页面走本地代理绕过 CORS/防盗链，等效手机原生通道）
:: ============================================================

set "APP_DIR=%~dp0"
set "PORT=8099"
if not "%H5PORT%"=="" set "PORT=%H5PORT%"
if not "%MOBILE_PORT%"=="" set "PORT=%MOBILE_PORT%"

title Web3D 手机端预览 (http://localhost:%PORT%)
echo.
echo  ============================================
echo   Web3D 手机端 H5 预览（含 CDN 代理）
echo   Dir: %APP_DIR%
echo   打开: http://localhost:%PORT%/create.html?devproxy=1
echo  ============================================
echo.

:: 检查 Node.js
where node >nul 2>&1
if errorlevel 1 (
    echo [错误] 未找到 Node.js，请先安装 Node.js 并加入 PATH
    pause
    exit /b 1
)

:: 检查 www 目录
if not exist "%APP_DIR%www\index.html" (
    echo [错误] 未找到 %APP_DIR%www\index.html
    pause
    exit /b 1
)

:: 端口占用则自动结束旧进程
netstat -ano | findstr ":%PORT% " | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo [警告] 端口 %PORT% 已被占用，尝试结束旧进程...
    for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":%PORT% " ^| findstr "LISTENING"') do (
        taskkill /PID %%a /F >nul 2>&1
    )
    timeout /t 1 /nobreak >nul
)

:: 把端口透传给 serve_h5.cjs（它读 H5PORT）
set "H5PORT=%PORT%"

echo [启动] H5 预览服务（CDN 代理已开，?devproxy=1 生效）...
echo [提示] 浏览器将打开: http://localhost:%PORT%/create.html?devproxy=1
echo [提示] 按 Ctrl+C 停止服务
echo.

:: 自动打开浏览器到带 devproxy 的入口
start "" "http://localhost:%PORT%/create.html?devproxy=1"

:: 前台启动（关闭窗口即停止）
node "%APP_DIR%serve_h5.cjs"

endlocal
