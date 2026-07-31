@echo off
chcp 65001 >nul
REM ═════════════════════════════════════════════════════════════════════════
REM Web3D 一键部署脚本（Windows）
REM 用法：
REM   deploy.bat           完整部署（打包前端 + 构建镜像 + 启动）
REM   deploy.bat --no-build 仅启动已有镜像
REM   deploy.bat --stop    停止所有容器
REM   deploy.bat --logs    查看后端日志
REM ═════════════════════════════════════════════════════════════════════════
setlocal enabledelayedexpansion
set "PROJECT_ROOT=%~dp0"
set "BACKEND_DIR=%PROJECT_ROOT%backend"
set "FRONTEND_DIR=%PROJECT_ROOT%src\web-frontend"
set "DIST_DIR=%FRONTEND_DIR%\dist"

set "ACTION=deploy"
if "%1"=="--no-build" set "ACTION=start-only"
if "%1"=="--stop" set "ACTION=stop"
if "%1"=="--logs" set "ACTION=logs"

REM ── 前置检查 ──
where docker >nul 2>&1
if errorlevel 1 (
  echo [ERROR] 未检测到 Docker，请先安装 Docker Desktop：https://www.docker.com/products/docker-desktop
  pause & exit /b 1
)
echo [INFO] Docker 已就绪

if "%ACTION%"=="stop" (
  cd /d "%BACKEND_DIR%"
  echo [INFO] 停止所有容器...
  docker compose down
  echo [INFO] 已停止
  goto :eof
)

if "%ACTION%"=="logs" (
  cd /d "%BACKEND_DIR%"
  docker compose logs -f web3d-backend
  goto :eof
)

REM ── 1. 前端打包 ──
if "%ACTION%"=="deploy" (
  if not exist "%FRONTEND_DIR%" (
    echo [ERROR] 前端目录不存在：%FRONTEND_DIR%
    pause & exit /b 1
  )
  echo [INFO] 开始打包前端...
  cd /d "%FRONTEND_DIR%"
  npm config get registry | findstr /C:"npmmirror" >nul || npm config set registry https://registry.npmmirror.com
  call npm install --no-audit --no-fund
  call npm run build
  if not exist "%DIST_DIR%" (
    echo [ERROR] 前端打包失败：dist 目录未生成
    pause & exit /b 1
  )
  echo [INFO] 前端打包完成
)

REM ── 2. 启动容器 ──
cd /d "%BACKEND_DIR%"
echo [INFO] 构建并启动容器...
docker compose up -d --build
echo [INFO] 等待服务启动...
timeout /t 8 >nul
docker compose ps

REM ── 3. 自检 ──
echo [INFO] 部署自检...
curl -fsS http://localhost:8000/health >nul 2>&1 && echo [OK] 后端 API 健康 || echo [WARN] 后端未响应，运行 deploy.bat --logs 查看
curl -fsS http://localhost/ >nul 2>&1 && echo [OK] 前端可访问 http://localhost/ || echo [WARN] Nginx 未响应，检查 80 端口

echo.
echo [INFO] 手机端访问：浏览器打开 http://服务器IP/ 即可（同域反代，无需配置端口）
echo [INFO] 后台地址：http://服务器IP/admin/login
pause
