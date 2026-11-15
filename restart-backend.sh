#!/usr/bin/env bash
# Web3D 后端快速重启脚本（Git Bash / WSL 可用）
# 自动停止占用 8000 端口的进程，并用 .venv312 重新启动后端

set -e

ROOT=$(cd "$(dirname "$0")" && pwd)
PYTHON="$ROOT/.venv312/Scripts/python.exe"

echo ""
echo "========================================"
echo "  Web3D 后端快速重启"
echo "========================================"
echo ""

# 停止占用 8000 端口的进程
# ★ 必须只匹配 LISTENING：netstat 里连着 8000 的还有 ESTABLISHED 的客户端
#   （前端 dev server / 浏览器 / 手机热更新长连接）。不加这个过滤会把它们一起杀掉。
echo "[1/3] 正在停止监听 8000 端口的进程..."
for pid in $(netstat -ano 2>/dev/null | grep -E ":8000\s+.*LISTENING" | awk '{print $NF}' | sort -u); do
    if [[ "$pid" =~ ^[0-9]+$ ]]; then
        echo "  - 停止 PID $pid"
        taskkill //F //PID "$pid" >/dev/null 2>&1 || true
    fi
done

# 兜底：杀掉所有命令行包含 uvicorn 的 python.exe
echo "[2/3] 正在扫描残留 uvicorn 进程..."
for pid in $(wmic process where "commandline like '%uvicorn%'" get processid /format:csv 2>/dev/null | tail -n +2 | grep -oP '\d+' | sort -u); do
    echo "  - 停止 PID $pid"
    taskkill //F //PID "$pid" >/dev/null 2>&1 || true
done

sleep 2

# 启动后端
echo "[3/4] 正在用 .venv312 启动后端..."
if [ ! -f "$PYTHON" ]; then
    echo "[错误] 未找到 .venv312，请先运行「启动本地开发.bat」"
    read -n 1 -s -r -p "按任意键退出..."
    exit 1
fi

# ★ --reload 是**必需的**，不是可选优化：
#   不带它时，新增/修改的后端代码在已运行的进程里根本不会加载 —— 表现为
#   "接口明明写了却一直 404"，排查时极易误判成路由写错（2026-10-12 的
#   /settings/supersplat/grab 就为此白查了很久：openapi.json 里根本没有该路由）。
#   注意：这是**开发用**脚本；生产部署不要带 --reload。
cmd //c start "Web3D Backend API" cmd //k "cd /d $ROOT\\backend && $PYTHON -m uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload"

# 启动是异步开新窗口，这里轮询等它真正就绪，避免"脚本说成功了、其实还在导入"
echo ""
echo "[4/4] 等待后端就绪..."
OK=0
for i in $(seq 1 30); do
    sleep 2
    if curl -s -m 3 http://127.0.0.1:8000/health >/dev/null 2>&1; then OK=1; break; fi
done

echo ""
if [ "$OK" = "1" ]; then
    echo "✅ 后端已就绪（http://localhost:8000/health 返回 200，已启用 --reload）。"
    echo "   改后端 .py 会自动重载，无需再跑本脚本。"
else
    echo "⚠ 60 秒内未探到 /health。请查看新窗口的日志："
    echo "   · 端口被别的进程占了（换 --port）"
    echo "   · 依赖缺失 / 导入报错（最常见）"
    echo "   自查：curl http://127.0.0.1:8000/health"
fi
echo ""
read -n 1 -s -r -p "按任意键退出..."
