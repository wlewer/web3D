#!/usr/bin/env bash
# Web3D 强制结束所有 uvicorn 进程，释放 8000 端口
# 用法: bash scripts/kill-uvicorn.sh  (Git Bash / WSL 原生运行，使用 /dev/null，不生成 nul)
set -u

echo "正在清理 uvicorn 进程..."
# 按端口 8000 精准杀
for pid in $(netstat -ano 2>/dev/null | grep -E ":8000 " | awk '{print $5}' | sort -u); do
    if [[ "$pid" =~ ^[0-9]+$ ]]; then
        echo "  - 停止 PID $pid (port 8000)"
        taskkill //F //PID "$pid" >/dev/null 2>&1 || true
    fi
done

# 兜底：命令行包含 uvicorn 的 python 进程
for pid in $(wmic process where "commandline like '%uvicorn%'" get processid /format:csv 2>/dev/null | tail -n +2 | grep -oP '\d+' | sort -u); do
    echo "  - 停止 PID $pid (uvicorn)"
    taskkill //F //PID "$pid" >/dev/null 2>&1 || true
done

sleep 1
echo "8000 端口检查:"
netstat -ano 2>/dev/null | grep -E ":8000 " || echo "  8000_FREED"
