@echo off
chcp 65001 >nul
REM ═════════════════════════════════════════════════════════════════════════
REM Web3D 离线交付包构建脚本（你方 / 打包机运行，客户不运行此脚本）
REM 产出：可直接发给客户的离线交付包（不含源码，含镜像 tar + 前端 dist）
REM
REM 产物目录：release-offline\
REM   backend\docker-compose.offline.yml
REM   backend\images\web3d-backend.offline.tar
REM   backend\images\web3d-nginx.offline.tar
REM   backend\database\init_database.sql
REM   backend\nginx\*
REM   src\web-frontend\dist\
REM ═════════════════════════════════════════════════════════════════════════
setlocal enabledelayedexpansion
set "PROJECT_ROOT=%~dp0"
set "BACKEND_DIR=%PROJECT_ROOT%backend"
set "FRONTEND_DIR=%PROJECT_ROOT%src\web-frontend"
set "DIST_DIR=%FRONTEND_DIR%\dist"
set "RELEASE_DIR=%PROJECT_ROOT%release-offline"
set "REL_BACKEND=%RELEASE_DIR%\backend"
set "REL_IMAGES=%REL_BACKEND%\images"

REM ── 前置检查 ──
where docker >nul 2>&1 || (echo [ERROR] 本机需要 Docker 来构建镜像 & pause & exit /b 1)

REM ── 1. 前端打包 ──
echo [INFO] 打包前端...
if not exist "%FRONTEND_DIR%" (echo [ERROR] 前端目录不存在 & pause & exit /b 1)
REM 🔴 Monorepo hoist 模式：依赖统一在根 node_modules，禁止在子目录 src\web-frontend 执行 npm install
REM    否则会在子目录重建 node_modules（违反根目录规范 + 依赖分裂）
REM    安装改到根目录；构建仍在子目录执行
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
REM 清理历史误建的子目录 node_modules 缓存（如有）
if exist "%FRONTEND_DIR%\node_modules" (rmdir /s /q "%FRONTEND_DIR%\node_modules" 2>nul)
call npm run build
if not exist "%DIST_DIR%" (echo [ERROR] 前端打包失败 & pause & exit /b 1)
echo [INFO] 前端打包完成

REM ── 2. 构建后端镜像 ──
echo [INFO] 构建后端镜像 web3d-backend:offline ...
cd /d "%BACKEND_DIR%"
docker build -t web3d-backend:offline -f Dockerfile . || (echo [ERROR] 后端镜像构建失败 & pause & exit /b 1)
echo [INFO] 构建 Nginx 镜像 web3d-nginx:offline ...
docker build -t web3d-nginx:offline -f nginx/Dockerfile.nginx ./nginx || (echo [ERROR] Nginx 镜像构建失败 & pause & exit /b 1)

REM ── 3. 导出镜像 tar ──
echo [INFO] 导出镜像 tar（可能几百 MB ~ 几 GB，请耐心等待）...
if not exist "%REL_IMAGES%" mkdir "%REL_IMAGES%"
docker save web3d-backend:offline -o "%REL_IMAGES%\web3d-backend.offline.tar" || (echo [ERROR] 后端 tar 导出失败 & pause & exit /b 1)
docker save web3d-nginx:offline  -o "%REL_IMAGES%\web3d-nginx.offline.tar" || (echo [ERROR] Nginx tar 导出失败 & pause & exit /b 1)
echo [INFO] 镜像导出完成

REM ── 4. 复制交付文件（不含源码）──
echo [INFO] 复制交付文件...
if not exist "%REL_BACKEND%" mkdir "%REL_BACKEND%"
copy /Y "%BACKEND_DIR%\docker-compose.offline.yml" "%REL_BACKEND%\" >nul
if exist "%BACKEND_DIR%\database" xcopy /E /I /Y "%BACKEND_DIR%\database" "%REL_BACKEND%\database" >nul
if exist "%BACKEND_DIR%\nginx" xcopy /E /I /Y "%BACKEND_DIR%\nginx" "%REL_BACKEND%\nginx" >nul
if not exist "%REL_BACKEND%\nginx\ssl" mkdir "%REL_BACKEND%\nginx\ssl"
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
pause
