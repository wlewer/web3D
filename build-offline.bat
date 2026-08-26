@echo off
chcp 65001 >nul
REM =====================================================================
REM Web3D offline delivery package build script (run by packager, NOT by customer)
REM Output: release-offline\ that can be sent to customer (no source, with image tars + frontend dist)
REM
REM Key changes for true offline:
REM   1) First docker load all base image tars (postgres/redis/minio/python/nginx/node),
REM      otherwise docker build cannot pull them in offline env.
REM   2) Added web3d-convert (model format conversion microservice) image build + export.
REM   3) Copy those base image tars into delivery images/, customer deploy.bat loads all,
REM      achieving true offline (customer server works with zero internet).
REM
REM Output dir: release-offline\
REM   backend\docker-compose.offline.yml
REM   backend\images\web3d-backend.offline.tar
REM   backend\images\web3d-nginx.offline.tar
REM   backend\images\web3d-convert.offline.tar
REM   backend\images\postgres-16-alpine.tar   (base image, required offline)
REM   backend\images\redis-7-alpine.tar        (base image, required offline)
REM   backend\images\minio-latest.tar          (base image, required offline)
REM   backend\images\python-3.12-slim.tar      (base image, for backend build, also given to customer)
REM   backend\images\nginx-1.25-alpine.tar     (base image, for nginx build, also given to customer)
REM   backend\images\node-current-alpine.tar   (base image, for convert build, also given to customer)
REM   backend\images\web3d-opensplat.cpu.tar   (optional: local CPU training, see below)
REM   backend\database\init_database.sql
REM   backend\nginx\*
REM   backend\uploads\  backend\models\  backend\logs\   (runtime mount dirs, empty)
REM   src\web-frontend\dist\
REM
REM Training build (optional): for customer-side local CPU training, put web3d-opensplat:cpu tar
REM   (e.g. web3d-opensplat.cpu.tar) into BASE_IMAGES_SRC, set BUILD_TRAINING=1 below.
REM   Build uses backend/Dockerfile.train (FROM web3d-opensplat:cpu) so opensplat shares the
REM   backend container (no business code change needed).
REM =====================================================================
setlocal enabledelayedexpansion
set "PROJECT_ROOT=%~dp0"
set "BACKEND_DIR=%PROJECT_ROOT%backend"
set "FRONTEND_DIR=%PROJECT_ROOT%src\web-frontend"
set "DIST_DIR=%FRONTEND_DIR%\dist"
set "RELEASE_DIR=%PROJECT_ROOT%release-offline"
set "REL_BACKEND=%RELEASE_DIR%\backend"
set "REL_IMAGES=%REL_BACKEND%\images"

REM -- base image tar source (offline base images you already pulled) --
set "BASE_IMAGES_SRC=E:\软件开发\Agent-project\docker-image\Web3D-images"
REM optional: build training backend (requires web3d-opensplat:cpu loaded)
set "BUILD_TRAINING=1"
REM optional: skip frontend build (set 1 for backend-only iteration, uses existing dist)
set "SKIP_FRONTEND_BUILD=0"
REM optional: bake dev SQLite data into package so customer is out-of-box with data.
REM   1 = copy backend/web3d.db -> release-offline/backend/seed/web3d.db,
REM       backend auto-syncs it to PostgreSQL on first start (AUTO_MIGRATE_SEED env).
REM   0 = no seed, customer starts empty (admin imports data later).
set "SEED_DEV_DATA=0"

REM -- precheck --
where docker >nul 2>&1 || (echo [ERROR] Docker required to build images & pause & exit /b 1)
if not exist "%BASE_IMAGES_SRC%" (
  echo [ERROR] base image dir not found: %BASE_IMAGES_SRC%
  echo [ERROR] edit BASE_IMAGES_SRC at top of this script to your base image tar dir.
  pause & exit /b 1
)

REM -- 0. load all base image tars first (ensure offline build works) --
echo [INFO] loading base image tars (from %BASE_IMAGES_SRC%)...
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
    docker load -i "%BASE_IMAGES_SRC%\%%~f" || (echo [ERROR] failed to load base image %%~f & pause & exit /b 1)
  ) else (
    echo [WARN] missing base image tar: %BASE_IMAGES_SRC%\%%~f (ok if customer online, fails offline)
  )
)
REM defensive: ensure minio tag matches compose minio/minio:latest
for /f "tokens=*" %%i in ('docker images --format "{{.Repository}}:{{.Tag}}" 2^>nul ^| findstr /I "minio"') do (
  if /I not "%%i"=="minio/minio:latest" (
    echo [INFO] re-tag %%i -> minio/minio:latest
    docker tag "%%i" minio/minio:latest
  )
)
REM defensive: ensure node tag matches convert Dockerfile node:current-alpine
REM (docker.io node:current-alpine is a floating tag; after save it shows node:current-alpine3.xx)
for /f "tokens=*" %%i in ('docker images --format "{{.Repository}}:{{.Tag}}" 2^>nul ^| findstr /I "current-alpine"') do (
  if /I not "%%i"=="node:current-alpine" (
    echo [INFO] re-tag %%i -> node:current-alpine
    docker tag "%%i" node:current-alpine
  )
)
REM optional: training image
if "%BUILD_TRAINING%"=="1" (
  if exist "%BASE_IMAGES_SRC%\opensplat_cpu.tar" (
    echo [INFO] load opensplat_cpu.tar ...
    docker load -i "%BASE_IMAGES_SRC%\opensplat_cpu.tar" || (echo [ERROR] failed to load training image & pause & exit /b 1)
    REM align Dockerfile.train FROM web3d-opensplat:so:cpu (tar image may be named opensplat:cpu)
    for /f "tokens=*" %%i in ('docker images --format "{{.Repository}}:{{.Tag}}" 2^>nul ^| findstr /I "opensplat"') do (
      if /I not "%%i"=="web3d-opensplat:cpu" ( docker tag "%%i" web3d-opensplat:cpu )
    )
  ) else (
    echo [ERROR] BUILD_TRAINING=1 but missing opensplat_cpu.tar (should be in %BASE_IMAGES_SRC%\)
    pause & exit /b 1
  )
)

REM -- 1. build frontend --
if "%SKIP_FRONTEND_BUILD%"=="1" (
  echo [INFO] SKIP_FRONTEND_BUILD=1, skipping frontend build (using existing dist)
  if not exist "%DIST_DIR%" (echo [ERROR] dist missing, run build once first & pause & exit /b 1)
) else (
  echo [INFO] building frontend...
  if not exist "%FRONTEND_DIR%" (echo [ERROR] frontend dir not found & pause & exit /b 1)
  REM Monorepo hoist: deps live in root node_modules, never npm install in src\web-frontend
  if not exist "%PROJECT_ROOT%node_modules\vite" (
      echo [INFO] root deps missing, installing at root (hoist)...
      cd /d "%PROJECT_ROOT%"
      npm config get registry | findstr /C:"npmmirror" >nul || npm config set registry https://registry.npmmirror.com
      call npm install --no-audit --no-fund
      cd /d "%FRONTEND_DIR%"
  ) else (
      echo [INFO] root deps exist (hoist), skip subdir install
      cd /d "%FRONTEND_DIR%"
  )
  if exist "%FRONTEND_DIR%\node_modules" (rmdir /s /q "%FRONTEND_DIR%\node_modules" 2>nul)
  call npm run build
  if not exist "%DIST_DIR%" (echo [ERROR] frontend build failed & pause & exit /b 1)
  echo [INFO] frontend build done
)

REM -- 2. build images --
echo [INFO] building backend image web3d-backend:offline ...
cd /d "%BACKEND_DIR%"
if "%BUILD_TRAINING%"=="1" (
  docker build -t web3d-backend:offline -f Dockerfile.train . || (echo [ERROR] training backend build failed & pause & exit /b 1)
) else (
  docker build -t web3d-backend:offline -f Dockerfile . || (echo [ERROR] backend build failed & pause & exit /b 1)
)
echo [INFO] building Nginx image web3d-nginx:offline ...
docker build -t web3d-nginx:offline -f nginx/Dockerfile.nginx ./nginx || (echo [ERROR] Nginx build failed & pause & exit /b 1)
echo [INFO] building convert image web3d-convert:offline ...
docker build -t web3d-convert:offline -f ../services/splat-convert-service/Dockerfile ../services/splat-convert-service || (echo [ERROR] convert build failed & pause & exit /b 1)

REM -- 3. export image tars --
echo [INFO] exporting image tars (may be hundreds of MB ~ several GB, please wait)...
if not exist "%REL_IMAGES%" mkdir "%REL_IMAGES%"
docker save web3d-backend:offline -o "%REL_IMAGES%\web3d-backend.offline.tar" || (echo [ERROR] backend tar export failed & pause & exit /b 1)
docker save web3d-nginx:offline  -o "%REL_IMAGES%\web3d-nginx.offline.tar" || (echo [ERROR] Nginx tar export failed & pause & exit /b 1)
docker save web3d-convert:offline -o "%REL_IMAGES%\web3d-convert.offline.tar" || (echo [ERROR] convert tar export failed & pause & exit /b 1)

REM -- 4. copy base image tars into delivery (true offline) --
echo [INFO] copying base image tars into delivery images/ ...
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
  if exist "%BASE_IMAGES_SRC%\opensplat_cpu.tar" (
    copy /Y "%BASE_IMAGES_SRC%\opensplat_cpu.tar" "%REL_IMAGES%\web3d-opensplat.cpu.tar" >nul
  )
)

REM -- 5. copy delivery files (no source) --
echo [INFO] copying delivery files...
if not exist "%REL_BACKEND%" mkdir "%REL_BACKEND%"
copy /Y "%BACKEND_DIR%\docker-compose.offline.yml" "%REL_BACKEND%\" >nul
if exist "%BACKEND_DIR%\database" xcopy /E /I /Y "%BACKEND_DIR%\database" "%REL_BACKEND%\database" >nul
if exist "%BACKEND_DIR%\nginx" xcopy /E /I /Y "%BACKEND_DIR%\nginx" "%REL_BACKEND%\nginx" >nul
if not exist "%REL_BACKEND%\nginx\ssl" mkdir "%REL_BACKEND%\nginx\ssl"
REM runtime mount dirs (empty)
if not exist "%REL_BACKEND%\uploads" mkdir "%REL_BACKEND%\uploads"
if not exist "%REL_BACKEND%\models"  mkdir "%REL_BACKEND%\models"
if not exist "%REL_BACKEND%\logs"    mkdir "%REL_BACKEND%\logs"
REM -- 5b. 开箱即用种子数据（AUTO_MIGRATE_SEED）--
REM    ★ 优先用「精选种子」backend/seed/web3d.db（仅含 34 个精选模型，体积小）--
REM      该文件由打包人员维护，build-offline 自动同步到交付包，无需客户懂代码。
REM    ★ 若 SEED_DEV_DATA=1 且不存在精选种子，则退回「整库开发数据」（体积大，慎用）。
if exist "%BACKEND_DIR%\seed\web3d.db" (
  if not exist "%REL_BACKEND%\seed" mkdir "%REL_BACKEND%\seed"
  copy /Y "%BACKEND_DIR%\seed\web3d.db" "%REL_BACKEND%\seed\web3d.db" >nul
  echo [INFO] 已打包精选种子 backend/seed/web3d.db (仅 34 个精选模型，客户启动即自动同步)
) else if "%SEED_DEV_DATA%"=="1" (
  if exist "%BACKEND_DIR%\web3d.db" (
    if not exist "%REL_BACKEND%\seed" mkdir "%REL_BACKEND%\seed"
    copy /Y "%BACKEND_DIR%\web3d.db" "%REL_BACKEND%\seed\web3d.db" >nul
    echo [WARN] 未找到精选种子，已退回整库开发数据 SEED_DEV_DATA=1（体积大，慎用）
  ) else (
    echo [WARN] 无种子可打包（backend/seed/web3d.db 与 backend/web3d.db 均缺失）
  )
) else (
  echo [INFO] 无精选种子且无 SEED_DEV_DATA，交付包不含初始化数据（客户启动为空）
)
REM copy frontend dist
if not exist "%RELEASE_DIR%\src\web-frontend" mkdir "%RELEASE_DIR%\src\web-frontend"
xcopy /E /I /Y "%DIST_DIR%" "%RELEASE_DIR%\src\web-frontend\dist" >nul
REM copy deploy scripts (customer uses)
copy /Y "%PROJECT_ROOT%\deploy.bat" "%RELEASE_DIR%\" >nul
copy /Y "%PROJECT_ROOT%\deploy.sh" "%RELEASE_DIR%\" >nul

echo.
echo [INFO] offline delivery package generated: %RELEASE_DIR%
echo [INFO] compress the whole release-offline\ dir and send to customer; customer runs deploy.bat after unzip.
echo [INFO] package contains NO .tsx / .py source (source baked into image tars).
echo [INFO] image list: web3d-backend / web3d-nginx / web3d-convert + base images (postgres/redis/minio/python/nginx/node).
if "%BUILD_TRAINING%"=="1" echo [INFO] training backend included (web3d-opensplat:cpu baked into web3d-backend).
pause
