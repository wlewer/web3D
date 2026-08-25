@echo off
chcp 65001 >nul
REM ═════════════════════════════════════════════════════════════════════════
REM Web3D 离线交付包构建脚本（你方 / 打包机运行，客户不运行此脚本）
REM 产出：可直接发给客户的离线交付包（不含源码，含镜像 tar + 前端 dist）
REM
REM 关键改动（真·离线闭环）：
REM   1) 先把「基础镜像 tar」(postgres/redis/minio/python/nginx/node) 全部 docker load，
REM      否则后续 docker build 这些基础镜像在离线环境拉不到。
REM   2) 新增 web3d-convert（模型格式转换微服务）镜像的构建与导出。
REM   3) 把上述基础镜像 tar 一并拷入交付包 images/，客户 deploy.bat 会全部 load，
REM      实现真正离线（客户服务器完全无外网也能跑）。
REM
REM 产物目录：release-offline\
REM   backend\docker-compose.offline.yml
REM   backend\images\web3d-backend.offline.tar
REM   backend\images\web3d-nginx.offline.tar
REM   backend\images\web3d-convert.offline.tar
REM   backend\images\postgres-16-alpine.tar   (基础镜像，离线必须)
REM   backend\images\redis-7-alpine.tar        (基础镜像，离线必须)
REM   backend\images\minio-latest.tar          (基础镜像，离线必须)
REM   backend\images\python-3.12-slim.tar      (基础镜像，构建后端用，也提供给客户)
REM   backend\images\nginx-1.25-alpine.tar     (基础镜像，构建 nginx 用，也提供给客户)
REM   backend\images\node-current-alpine.tar   (基础镜像，构建转换服务用，也提供给客户)
REM   backend\images\web3d-opensplat.cpu.tar   (可选：本地 CPU 训练，需自备，见下方说明)
REM   backend\database\init_database.sql
REM   backend\nginx\*
REM   backend\uploads\  backend\models\  backend\logs\   (运行时挂载目录，空)
REM   src\web-frontend\dist\
REM
REM 训练版（可选）：若需客户侧本地 CPU 训练，请把 web3d-opensplat:cpu 的 tar
REM   放到 BASE_IMAGES_SRC 目录（如 web3d-opensplat.cpu.tar），并把下面
REM   BUILD_TRAINING 设为 1。构建会用 backend/Dockerfile.train（FROM web3d-opensplat:cpu）
REM   来打包后端镜像，使 opensplat 运行环境与后端同容器（无需改业务代码）。
REM ═════════════════════════════════════════════════════════════════════════
setlocal enabledelayedexpansion
set "PROJECT_ROOT=%~dp0"
set "BACKEND_DIR=%PROJECT_ROOT%backend"
set "FRONTEND_DIR=%PROJECT_ROOT%src\web-frontend"
set "DIST_DIR=%FRONTEND_DIR%\dist"
set "RELEASE_DIR=%PROJECT_ROOT%release-offline"
set "REL_BACKEND=%RELEASE_DIR%\backend"
set "REL_IMAGES=%REL_BACKEND%\images"

REM ── 基础镜像 tar 来源（你本机已拉取的离线基础镜像集合）──
set "BASE_IMAGES_SRC=D:\boston\C办公应用\A开发环境\docker-images"
REM 可选：是否构建训练版后端（需要 web3d-opensplat:cpu 镜像已 load）
set "BUILD_TRAINING=0"

REM ── 前置检查 ──
where docker >nul 2>&1 || (echo [ERROR] 本机需要 Docker 来构建镜像 & pause & exit /b 1)
if not exist "%BASE_IMAGES_SRC%" (
  echo [ERROR] 基础镜像目录不存在：%BASE_IMAGES_SRC%
  echo [ERROR] 请修改本脚本顶部的 BASE_IMAGES_SRC 指向你存放基础镜像 tar 的目录。
  pause & exit /b 1
)

REM ── 0. 先加载所有基础镜像 tar（保证后续 build 离线可用）──
echo [INFO] 加载基础镜像 tar（来自 %BASE_IMAGES_SRC%）...
for %%f in (
  "postgres-16-alpine.tar"
  "redis-7-alpine.tar"
  "minio-latest.tar"
  "python-3.12-slim.tar"
  "nginx-1.25-alpine.tar"
  "node-current-alpine.tar"
) do (
  if exist "%BASE_IMAGES_SRC%\%%~f" (
    echo [INFO] load %%~f ...
    docker load -i "%BASE_IMAGES_SRC%\%%~f" || (echo [ERROR] 加载基础镜像失败 %%~f & pause & exit /b 1)
  ) else (
    echo [WARN] 缺少基础镜像 tar：%BASE_IMAGES_SRC%\%%~f（如客户联网可忽略，但离线会失败）
  )
)
REM 防御：确保 minio 镜像标签与 compose 中 minio/minio:latest 一致
for /f "tokens=*" %%i in ('docker images --format "{{.Repository}}:{{.Tag}}" 2^>nul ^| findstr /I "minio"') do (
  if /I not "%%i"=="minio/minio:latest" (
    echo [INFO] 将 %%i 重新打标签为 minio/minio:latest
    docker tag "%%i" minio/minio:latest
  )
)
REM 可选：训练镜像
if "%BUILD_TRAINING%"=="1" (
  if exist "%BASE_IMAGES_SRC%\web3d-opensplat.cpu.tar" (
    echo [INFO] load web3d-opensplat.cpu.tar ...
    docker load -i "%BASE_IMAGES_SRC%\web3d-opensplat.cpu.tar" || (echo [ERROR] 加载训练镜像失败 & pause & exit /b 1)
  ) else (
    echo [ERROR] BUILD_TRAINING=1 但缺少 web3d-opensplat.cpu.tar，请先准备 CPU 训练镜像 tar。
    pause & exit /b 1
  )
)

REM ── 1. 前端打包 ──
echo [INFO] 打包前端...
if not exist "%FRONTEND_DIR%" (echo [ERROR] 前端目录不存在 & pause & exit /b 1)
REM 🔴 Monorepo hoist 模式：依赖统一在根 node_modules，禁止在子目录 src\web-frontend 执行 npm install
if not exist "%PROJECT_ROOT%node_modules\vite" (
    echo [INFO] 根依赖缺失，先在根目录安装（hoist）...
    cd /d "%PROJECT_ROOT%"
    npm config get registry | findstr /C:"npmmirror" >nul || npm config set registry https://registry.npmmirror.com
    call npm install --no-audit --no-fund
    cd /d "%FRONTEND_DIR%"
) else (
    echo [INFO] 根依赖已存在（hoist），跳过子目录 install
    cd /d "%FRONTEND_DIR%"
)
if exist "%FRONTEND_DIR%\node_modules" (rmdir /s /q "%FRONTEND_DIR%\node_modules" 2>nul)
call npm run build
if not exist "%DIST_DIR%" (echo [ERROR] 前端打包失败 & pause & exit /b 1)
echo [INFO] 前端打包完成

REM ── 2. 构建镜像 ──
echo [INFO] 构建后端镜像 web3d-backend:offline ...
cd /d "%BACKEND_DIR%"
if "%BUILD_TRAINING%"=="1" (
  docker build -t web3d-backend:offline -f Dockerfile.train . || (echo [ERROR] 训练版后端镜像构建失败 & pause & exit /b 1)
) else (
  docker build -t web3d-backend:offline -f Dockerfile . || (echo [ERROR] 后端镜像构建失败 & pause & exit /b 1)
)
echo [INFO] 构建 Nginx 镜像 web3d-nginx:offline ...
docker build -t web3d-nginx:offline -f nginx/Dockerfile.nginx ./nginx || (echo [ERROR] Nginx 镜像构建失败 & pause & exit /b 1)
echo [INFO] 构建转换服务镜像 web3d-convert:offline ...
docker build -t web3d-convert:offline -f ../services/splat-convert-service/Dockerfile ../services/splat-convert-service || (echo [ERROR] 转换服务镜像构建失败 & pause & exit /b 1)

REM ── 3. 导出镜像 tar ──
echo [INFO] 导出镜像 tar（可能几百 MB ~ 几 GB，请耐心等待）...
if not exist "%REL_IMAGES%" mkdir "%REL_IMAGES%"
docker save web3d-backend:offline -o "%REL_IMAGES%\web3d-backend.offline.tar" || (echo [ERROR] 后端 tar 导出失败 & pause & exit /b 1)
docker save web3d-nginx:offline  -o "%REL_IMAGES%\web3d-nginx.offline.tar" || (echo [ERROR] Nginx tar 导出失败 & pause & exit /b 1)
docker save web3d-convert:offline -o "%REL_IMAGES%\web3d-convert.offline.tar" || (echo [ERROR] 转换服务 tar 导出失败 & pause & exit /b 1)

REM ── 4. 复制基础镜像 tar 进交付包（实现真·离线）──
echo [INFO] 复制基础镜像 tar 进交付包 images/ ...
for %%f in (
  "postgres-16-alpine.tar"
  "redis-7-alpine.tar"
  "minio-latest.tar"
  "python-3.12-slim.tar"
  "nginx-1.25-alpine.tar"
  "node-current-alpine.tar"
) do (
  if exist "%BASE_IMAGES_SRC%\%%~f" (
    copy /Y "%BASE_IMAGES_SRC%\%%~f" "%REL_IMAGES%\" >nul
  )
)
if "%BUILD_TRAINING%"=="1" (
  if exist "%BASE_IMAGES_SRC%\web3d-opensplat.cpu.tar" (
    copy /Y "%BASE_IMAGES_SRC%\web3d-opensplat.cpu.tar" "%REL_IMAGES%\web3d-opensplat.cpu.tar" >nul
  )
)

REM ── 5. 复制交付文件（不含源码）──
echo [INFO] 复制交付文件...
if not exist "%REL_BACKEND%" mkdir "%REL_BACKEND%"
copy /Y "%BACKEND_DIR%\docker-compose.offline.yml" "%REL_BACKEND%\" >nul
if exist "%BACKEND_DIR%\database" xcopy /E /I /Y "%BACKEND_DIR%\database" "%REL_BACKEND%\database" >nul
if exist "%BACKEND_DIR%\nginx" xcopy /E /I /Y "%BACKEND_DIR%\nginx" "%REL_BACKEND%\nginx" >nul
if not exist "%REL_BACKEND%\nginx\ssl" mkdir "%REL_BACKEND%\nginx\ssl"
REM 运行时挂载目录（空）
if not exist "%REL_BACKEND%\uploads" mkdir "%REL_BACKEND%\uploads"
if not exist "%REL_BACKEND%\models"  mkdir "%REL_BACKEND%\models"
if not exist "%REL_BACKEND%\logs"    mkdir "%REL_BACKEND%\logs"
REM 复制前端 dist
if not exist "%RELEASE_DIR%\src\web-frontend" mkdir "%RELEASE_DIR%\src\web-frontend"
xcopy /E /I /Y "%DIST_DIR%" "%RELEASE_DIR%\src\web-frontend\dist" >nul
REM 复制部署脚本（客户用）
copy /Y "%PROJECT_ROOT%\deploy.bat" "%RELEASE_DIR%\" >nul
copy /Y "%PROJECT_ROOT%\deploy.sh" "%RELEASE_DIR%\" >nul

echo.
echo [INFO] 离线交付包已生成：%RELEASE_DIR%
echo [INFO] 请将整个 release-offline\ 目录压缩发给客户，客户解压后运行 deploy.bat 即可。
echo [INFO] 交付包不含任何 .tsx / .py 源码（源码已烘焙进镜像 tar）。
echo [INFO] 离线镜像清单：web3d-backend / web3d-nginx / web3d-convert + 基础镜像(postgres/redis/minio/python/nginx/node)。
if "%BUILD_TRAINING%"=="1" echo [INFO] 已包含训练版后端（web3d-opensplat:cpu 已烘焙进 web3d-backend）。
pause
