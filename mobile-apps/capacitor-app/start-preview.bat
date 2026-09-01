@echo off
chcp 65001 >nul 2>&1
setlocal EnableDelayedExpansion

:: ============================================================
::  Web3D 手机端预览启动脚本
::  用法：双击本文件 → 自动启动静态预览服务并打开浏览器
::  默认端口：8080（可改 PORT=xxxx）
::  停止：关闭此窗口 或 Ctrl+C
:: ============================================================

set "APP_DIR=%~dp0.."
set "PORT=8080"

:: 允许通过环境变量覆盖端口
if not "%MOBILE_PORT%"=="" set "PORT=%MOBILE_PORT%"

title Web3D 手机端预览 (http://localhost:%PORT%)

echo.
echo  ============================================
echo   Web3D 手机端预览服务
echo   根目录: %APP_DIR%
echo   地址:   http://localhost:%PORT%
echo  ============================================
echo.

:: 检查 Node.js
where node >nul 2>&1
if errorlevel 1 (
    echo [错误] 未找到 Node.js，请先安装 Node.js 并加入 PATH
    pause
    exit /b 1
)

:: 检查 www 目录是否存在
if not exist "%APP_DIR%\www\index.html" (
    echo [错误] 未找到 www\index.html，请确认目录结构正确
    pause
    exit /b 1
)

:: 检查端口是否被占用
netstat -ano | findstr ":%PORT% " | findstr "LISTENING" >nul 2>&1
if not errorlevel 1 (
    echo [警告] 端口 %PORT% 已被占用，尝试自动结束旧进程...
    for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":%PORT% " ^| findstr "LISTENING"') do (
        taskkill /PID %%a /F >nul 2>&1
    )
    timeout /t 1 /nobreak >nul
)

echo [启动] 静态预览服务...
echo [提示] 按 Ctrl+C 停止服务
echo.

:: 启动服务（前台运行，关闭窗口即停止）
node "%APP_DIR%\scripts\serve.mjs" %PORT%

endlocal
