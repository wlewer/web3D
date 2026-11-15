#!/usr/bin/env bash
# Web3D 后端统一启动脚本（Git Bash / WSL 原生运行版本）
# 1. 清理旧的 uvicorn 进程释放 8000
# 2. 用项目虚拟环境 .venv312 启动，避免系统 Python 接管
# 用法: bash scripts/start-backend.sh
set -u

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PYTHON="$ROOT/.venv312/Scripts/python.exe"

echo "========================================"
echo "  Web3D 后端统一启动 (.sh / Git Bash)"
echo "========================================"

echo "[1/2] 清理旧的 uvicorn 进程..."
bash "$ROOT/scripts/kill-uvicorn.sh" >/dev/null

echo "[2/2] 用项目虚拟环境启动后端 (端口 8000)..."
if [ ! -f "$PYTHON" ]; then
    echo "[错误] 未找到 .venv312，请先运行「启动本地开发.bat」或创建虚拟环境"
    exit 1
fi

cd "$ROOT/backend"
# 用 PowerShell 启动独立隐藏窗口，避免随 Git Bash 退出被杀死
powershell -NoProfile -Command "Start-Process -WindowStyle Hidden -FilePath '$PYTHON' -ArgumentList '-m','uvicorn','app.main:app','--host','0.0.0.0','--port','8000' -WorkingDirectory '$ROOT/backend'"
echo "已启动，稍后访问 http://localhost:8000/health 验证"
