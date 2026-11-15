@echo off
chcp 65001 >nul
REM ========================================
REM Web3D 项目备份打包脚本
REM 只打包真实开发使用的代码 + 配置文件，避开环境依赖和模型源文件
REM
REM 产出: web3d-backup-YYYYMMDD-HHMMSS.tar.gz
REM ========================================
setlocal enabledelayedexpansion

set "PROJECT_ROOT=%~dp0.."
set "BACKUP_DIR=%PROJECT_ROOT%\backups"
for /f %%T in ('powershell -NoProfile -Command "Get-Date -Format yyyyMMdd-HHmmss"') do set "TIMESTAMP=%%T"
set "BACKUP_NAME=web3d-backup-%TIMESTAMP%"
set "BACKUP_PATH=%BACKUP_DIR%\%BACKUP_NAME%.tar.gz"
set "MANIFEST=%BACKUP_DIR%\%BACKUP_NAME%-manifest.txt"

echo.
echo ========================================
echo   Web3D 项目代码备份打包
echo ========================================
echo.
echo 项目根目录: %PROJECT_ROOT%
echo 备份名称:   %BACKUP_NAME%.tar.gz
echo.

REM 检查 tar 是否可用 (Git Bash 自带)
where tar >nul 2>&1
if !errorlevel! neq 0 (
    echo ❌ 未找到 tar 命令，请安装 Git for Windows 或使用 PowerShell 版本
    pause
    exit /b 1
)

REM 创建备份目录
if not exist "%BACKUP_DIR%" mkdir "%BACKUP_DIR%"

echo [INFO] 开始打包 (排除环境依赖/模型/临时文件)...
echo.

REM 执行打包 (--exclude 规则严格过滤)
REM 注意: Git Bash 的 tar 会把 D:\ 当作远程主机, 需把输出路径转成 /d/... posix 形式
set "BACKUP_POSIX=/%BACKUP_PATH::=%"
set "BACKUP_POSIX=%BACKUP_POSIX:\=/%"
set "PROJECT_POSIX=/%PROJECT_ROOT::=%"
set "PROJECT_POSIX=%PROJECT_POSIX:\=/%"
bash -c "tar -czf '%BACKUP_POSIX%' \
  --exclude='.venv312' \
  --exclude='node_modules' \
  --exclude='*/node_modules' \
  --exclude='backend/models' \
  --exclude='backend/images' \
  --exclude='models' \
  --exclude='previews' \
  --exclude='artifacts' \
  --exclude='_screencheck' \
  --exclude='uploads' \
  --exclude='release-offline' \
  --exclude='backend-node-bak' \
  --exclude='vendors' \
  --exclude='dist-check' \
  --exclude='.tmp-verify-build*' \
  --exclude='__pycache__' \
  --exclude='*.pyc' \
  --exclude='*.db' \
  --exclude='web3d*.db' \
  --exclude='*.log' \
  --exclude='*.ply' \
  --exclude='*.splat' \
  --exclude='*.spz' \
  --exclude='*.glb' \
  --exclude='*.gltf' \
  --exclude='*.obj' \
  --exclude='*.onnx' \
  --exclude='*.pt' \
  --exclude='*.bin' \
  --exclude='*.safetensors' \
  --exclude='*.weights' \
  --exclude='*.ckpt' \
  --exclude='*.pth' \
  --exclude='*.tar.gz' \
  --exclude='*.zip' \
  --exclude='*.jpg' \
  --exclude='*.jpeg' \
  --exclude='*.png' \
  --exclude='*.webp' \
  --exclude='dist' \
  --exclude='build' \
  --exclude='.git' \
  --exclude='\$null' \
  --exclude='nul' \
  --exclude='_batchconv.mjs' \
  --exclude='_conv.mjs' \
  --exclude='_check_black.py' \
  --exclude='_check.json' \
  --exclude='_t.json' \
  --exclude='_tmp_showcase.json' \
  --exclude='_burger.ply' \
  --exclude='before-rotate.yaml' \
  --exclude='backend-run.log' \
  --exclude='frontend.log' \
  --exclude='build-offline.log' \
  -C '%PROJECT_POSIX%' ."

if !errorlevel! neq 0 (
    echo ❌ 打包失败
    pause
    exit /b 1
)

REM 生成清单
echo [INFO] 生成备份清单...
(
    echo Web3D 项目备份清单
    echo ============================
    echo 备份名称: %BACKUP_NAME%.tar.gz
    echo 生成时间: %DATE% %TIME%
    echo 项目根目录: %PROJECT_ROOT%
    echo.
    echo 排除的目录/文件:
    echo   .venv312/ (Python 虚拟环境 2.2GB)
    echo   node_modules/ (前端/Node 依赖 1.3GB)
    echo   backend/models/ (AI 模型权重 857MB)
    echo   models/ (示例模型)
    echo   previews/ artifacts/ _screencheck/ (预览/临时)
    echo   uploads/ (用户上传)
    echo   release-offline/ (交付包)
    echo   backend-node-bak/ (备份重复)
    echo   vendors/ (外部开源参考仓库，本地/子模块管理)
    echo   dist-check/ .tmp-verify-build*/ (Vite 临时验证产物)
    echo   __pycache__/ *.pyc (编译缓存)
    echo   *.db web3d*.db (数据库文件)
    echo   *.log (日志)
    echo   dist/ build/ (构建产物)
    echo   .git/ (版本历史)
    echo   $null nul 临时脚本/JSON
    echo.
    echo 包含的核心内容:
    echo   backend/app/ (Python 后端源码)
    echo   src/web-frontend/src/ (React 前端源码)
    echo   src/supersplat/ src/supersplat-viewer/ (3D 查看器)
    echo   services/splat-convert-service/src/ (Node 格式转换微服务)
    echo   miniprogram/ mobile-apps/capacitor-app/ (小程序/移动端)
    echo   scripts/ (自动化脚本)
    echo   docs/ (项目文档)
    echo   *.json *.bat *.md (配置/部署/说明)
    echo.
    echo 备份包大小:
    for %%A in ("%BACKUP_PATH%") do echo   %%~zA bytes
) > "%MANIFEST%"

echo.
echo ✅ 备份完成!
echo    文件: %BACKUP_PATH%
echo    清单: %MANIFEST%
echo.

REM 显示大小
for %%A in ("%BACKUP_PATH%") do (
    set /a SIZE_MB=%%~zA / 1048576
    echo 打包大小: !SIZE_MB! MB
)

echo.
echo ℹ️  此备份包可快速恢复开发环境:
echo    1. 解压到目标位置
echo    2. 运行 启动本地开发.bat 自动创建 .venv312 并安装依赖
echo    3. 下载 AI 模型权重到 backend/models/
echo.
pause
