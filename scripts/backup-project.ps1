# ========================================
# Web3D 项目备份打包脚本 (PowerShell)
# 只打包真实开发使用的代码 + 配置文件，避开环境依赖和模型源文件
# 产出: web3d-backup-YYYYMMDD-HHMMSS.tar.gz
# ========================================

$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $PSScriptRoot
$BackupDir = Join-Path $ProjectRoot "backups"
$Timestamp = Get-Date -Format "yyyyMMdd-HHmmss"
$BackupName = "web3d-backup-$Timestamp"
$BackupPath = Join-Path $BackupDir "$BackupName.tar.gz"
$ManifestPath = Join-Path $BackupDir "$BackupName-manifest.txt"

Write-Host ""
Write-Host "========================================" -ForegroundColor Cyan
Write-Host "  Web3D 项目代码备份打包" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Cyan
Write-Host ""
Write-Host "项目根目录: $ProjectRoot"
Write-Host "备份名称:   $BackupName.tar.gz"
Write-Host ""

# 检查 tar 可用性
if (-not (Get-Command tar -ErrorAction SilentlyContinue)) {
    Write-Host "❌ 未找到 tar 命令，请安装 Git for Windows" -ForegroundColor Red
    Read-Host "按 Enter 退出"
    exit 1
}

# 创建备份目录
if (-not (Test-Path $BackupDir)) {
    New-Item -ItemType Directory -Path $BackupDir -Force | Out-Null
}

# 排除列表 (相对路径, 基于项目根目录)
$Excludes = @(
    ".venv312",
    "node_modules", "*/node_modules",
    "backend/models", "backend/images",
    "models", "previews", "artifacts", "_screencheck",
    "uploads", "release-offline", "backend-node-bak",
    "vendors",
    "src/web-frontend/public/panoramas",
    "__pycache__", "*.pyc",
    "*.map", "*.d.ts", "*.tsbuildinfo",
    ".eslintcache", ".cache",
    "*.zip", "*.spz", "*.ply", "*.pt", "*.onnx", "*.pth", "*.weights",
    "*.db", "web3d*.db",
    "*.log",
    "dist", "build",
    ".git",
    "backups",
    "`$null", "nul",
    "_batchconv.mjs", "_conv.mjs", "_check_black.py",
    "_check.json", "_t.json", "_tmp_showcase.json",
    "_burger.ply", "before-rotate.yaml",
    "backend-run.log", "frontend.log", "build-offline.log"
)

Write-Host "[INFO] 开始打包 (排除环境依赖/模型/临时文件)..." -ForegroundColor Yellow
Write-Host ""

# 转换路径为 Git Bash 风格 (/d/...) 供 tar 使用
function Convert-ToGitPath($path) {
    $p = $path.Replace('\', '/')
    if ($p -match '^([A-Za-z]):/(.*)$') {
        return "/" + $Matches[1].ToLower() + "/" + $Matches[2]
    }
    return $p
}

$GitBackupPath = Convert-ToGitPath $BackupPath
$GitProjectRoot = Convert-ToGitPath $ProjectRoot

# 构建 tar 排除参数
$tarArgs = @("-czf", $GitBackupPath)
foreach ($ex in $Excludes) {
    $tarArgs += "--exclude=$ex"
}
$tarArgs += "-C"
$tarArgs += $GitProjectRoot
$tarArgs += "."

# 执行打包
try {
    & tar @tarArgs
    if ($LASTEXITCODE -ne 0) {
        throw "tar 返回错误码: $LASTEXITCODE"
    }
}
catch {
    Write-Host "❌ 打包失败: $_" -ForegroundColor Red
    Read-Host "按 Enter 退出"
    exit 1
}

# 生成清单
Write-Host "[INFO] 生成备份清单..." -ForegroundColor Yellow

$fileSize = (Get-Item $BackupPath).Length
$sizeMB = [math]::Round($fileSize / 1MB, 2)

$manifestContent = @"
Web3D 项目备份清单
============================
备份名称: $BackupName.tar.gz
生成时间: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')
项目根目录: $ProjectRoot
打包大小: $sizeMB MB ($fileSize bytes)

排除的目录/文件:
  .venv312/ (Python 虚拟环境)
  node_modules/ (前端/Node 依赖)
  backend/models/ (AI 模型权重)
  models/ (示例模型)
  previews/ artifacts/ _screencheck/ (预览/临时)
  uploads/ (用户上传)
  release-offline/ (交付包)
  backend-node-bak/ (备份重复)
  __pycache__/ *.pyc (编译缓存)
  *.db web3d*.db (数据库文件)
  *.log (日志)
  dist/ build/ (构建产物)
  .git/ (版本历史)
  `$null nul 临时脚本/JSON

包含的核心内容:
  backend/app/ (Python 后端源码)
  src/web-frontend/src/ (React 前端源码)
  src/supersplat/ src/supersplat-viewer/ (3D 查看器)
  backend-node/src/ (Node 转换服务)
  miniprogram/ mobile-apps/capacitor-app/ (小程序/移动端)
  scripts/ (自动化脚本)
  docs/ (项目文档)
  *.json *.bat *.md (配置/部署/说明)

恢复指南:
  1. 解压到目标位置
  2. 运行 启动本地开发.bat 自动创建 .venv312 并安装依赖
  3. 下载 AI 模型权重到 backend/models/
"@

Set-Content -Path $ManifestPath -Value $manifestContent -Encoding UTF8

Write-Host ""
Write-Host "✅ 备份完成!" -ForegroundColor Green
Write-Host "    文件: $BackupPath"
Write-Host "    清单: $ManifestPath"
Write-Host ""
Write-Host "打包大小: $sizeMB MB" -ForegroundColor Cyan
Write-Host ""
Write-Host "ℹ️  此备份包可快速恢复开发环境:" -ForegroundColor Yellow
Write-Host "    1. 解压到目标位置" -ForegroundColor Yellow
Write-Host "    2. 运行 启动本地开发.bat 自动创建 .venv312 并安装依赖" -ForegroundColor Yellow
Write-Host "    3. 下载 AI 模型权重到 backend/models/" -ForegroundColor Yellow
Write-Host ""
Read-Host "按 Enter 退出"
