@echo off
chcp 65001 >nul
REM ═════════════════════════════════════════════════════════════════════════
REM Web3D 离线一键部署脚本（方式 B：镜像 tar + 预构建 dist，不依赖源码）
REM
REM 适用场景：客户服务器已装 Docker，交付包已解压到本目录。
REM 交付包内容（由你方 build-offline.bat 生成）：
REM   backend\docker-compose.offline.yml
REM   backend\images\web3d-backend.offline.tar
REM   backend\images\web3d-nginx.offline.tar
REM   backend\images\web3d-convert.offline.tar
REM   backend\images\postgres-16-alpine.tar   (基础镜像)
REM   backend\images\redis-7-alpine.tar        (基础镜像)
REM   backend\images\minio-latest.tar          (基础镜像)
REM   backend\images\python-3.12-slim.tar      (基础镜像)
REM   backend\images\nginx-1.25-alpine.tar     (基础镜像)
REM   backend\images\node-current-alpine.tar   (基础镜像)
REM   backend\images\web3d-opensplat.cpu.tar   (可选：训练版才有)
REM   src\web-frontend\dist\            （前端静态产物）
REM   backend\nginx\ssl\                 （可选 HTTPS 证书）
REM   backend\uploads\ backend\models\ backend\logs\  （运行时目录，空）
REM
REM 用法：
REM   deploy.bat           离线部署（load 镜像 + 启动，不打包/不 build）
REM   deploy.bat --stop    停止所有容器
REM   deploy.bat --logs    查看后端日志
REM   deploy.bat --reload  重新加载镜像并重启（用于更新交付包后）
REM ═════════════════════════════════════════════════════════════════════════
setlocal enabledelayedexpansion
set "PROJECT_ROOT=%~dp0"
set "BACKEND_DIR=%PROJECT_ROOT%backend"
set "IMAGES_DIR=%BACKEND_DIR%\images"
set "COMPOSE_FILE=docker-compose.offline.yml"

set "ACTION=deploy"
if "%1"=="--stop" set "ACTION=stop"
if "%1"=="--logs" set "ACTION=logs"
if "%1"=="--reload" set "ACTION=reload"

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
  docker compose -f %COMPOSE_FILE% down
  echo [INFO] 已停止
  goto :eof
)

if "%ACTION%"=="logs" (
  cd /d "%BACKEND_DIR%"
  docker compose -f %COMPOSE_FILE% logs -f web3d-backend
  goto :eof
)

REM ── 加载离线镜像 ──
cd /d "%BACKEND_DIR%"
if not exist "%IMAGES_DIR%" (
  echo [ERROR] 未找到镜像目录：%IMAGES_DIR%
  echo [ERROR] 请确认交付包已完整解压（含 backend\images\*.tar）
  pause & exit /b 1
)

echo [INFO] 加载离线镜像（首次较慢，取决于 tar 大小）...
for %%f in ("%IMAGES_DIR%\*.tar") do (
  echo [INFO] 加载 %%~nxf ...
  docker load -i "%%f"
)

REM ── 启动容器 ──
echo [INFO] 启动容器...
docker compose -f %COMPOSE_FILE% up -d
echo [INFO] 等待服务启动...
timeout /t 8 >nul
docker compose -f %COMPOSE_FILE% ps

REM ── 自检（带重试，避免冷启动误报 WARN）──
echo [INFO] 部署自检（后端冷启动较慢，最多等待 90 秒）...
set "OK_B=0"
for /L %%i in (1,1,45) do (
  curl -fsS http://localhost:8000/health >nul 2>&1
  if not errorlevel 1 (set "OK_B=1" & goto :backend_ok)
  timeout /t 2 >nul
)
:backend_ok
if "%OK_B%"=="1" (echo [OK] 后端 API 健康) else (echo [WARN] 后端 90 秒内未响应，运行 deploy.bat --logs 查看)

curl -fsS http://localhost/ >nul 2>&1 && echo [OK] 前端可访问 http://localhost/ || echo [WARN] Nginx 未响应，检查 80 端口

echo.
echo [INFO] 手机端访问：浏览器打开 http://服务器IP/ 即可（同域反代，无需配置端口）
echo [INFO] 后台地址：http://服务器IP/admin/login
pause
