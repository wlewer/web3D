#!/usr/bin/env bash
# ═════════════════════════════════════════════════════════════════════════
# Web3D 一键部署脚本（Linux / macOS 服务器）
# 功能：前端打包 → 构建并启动全部 Docker 容器（后端 + PG + Redis + MinIO + Nginx）
# 用法：
#   ./deploy.sh            # 完整部署（打包前端 + 构建镜像 + 启动）
#   ./deploy.sh --no-build # 仅启动已有镜像（跳过前端打包与 docker build）
#   ./deploy.sh --stop     # 停止所有容器
#   ./deploy.sh --logs     # 查看后端日志
# ═════════════════════════════════════════════════════════════════════════
set -e

# 颜色输出
RED='\033[0;31m'; GREEN='\033[0;32m'; YELLOW='\033[1;33m'; NC='\033[0m'
info()  { echo -e "${GREEN}[INFO]${NC} $1"; }
warn()  { echo -e "${YELLOW}[WARN]${NC} $1"; }
error() { echo -e "${RED}[ERROR]${NC} $1"; exit 1; }

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND_DIR="$PROJECT_ROOT/backend"
FRONTEND_DIR="$PROJECT_ROOT/src/web-frontend"
DIST_DIR="$FRONTEND_DIR/dist"

# ── 参数解析 ──
ACTION="deploy"
for arg in "$@"; do
  case "$arg" in
    --no-build) ACTION="start-only" ;;
    --stop)     ACTION="stop" ;;
    --logs)     ACTION="logs" ;;
    -h|--help)  grep '^#' "$0" | sed 's/^#\s*//'; exit 0 ;;
  esac
done

# ── 前置检查 ──
check_docker() {
  if ! command -v docker >/dev/null 2>&1; then
    error "未检测到 Docker，请先安装：curl -fsSL https://get.daocloud.io/docker | sh"
  fi
  if ! docker compose version >/dev/null 2>&1; then
    error "未检测到 Docker Compose（v2）。请升级 Docker 到含 compose 插件的版本。"
  fi
  info "Docker $(docker --version | awk '{print $3}') 就绪"
}

# ── 1. 前端打包 ──
build_frontend() {
  if [ ! -d "$FRONTEND_DIR" ]; then
    error "前端目录不存在：$FRONTEND_DIR"
  fi
  info "开始打包前端（npm install + build）..."
  cd "$FRONTEND_DIR"
  # 国内环境加速
  if command -v npm >/dev/null 2>&1; then
    npm config get registry | grep -q "npmmirror\|taobao" || npm config set registry https://registry.npmmirror.com
    npm install --no-audit --no-fund
    # 注意：不设置 VITE_API_BASE_URL → 前端走相对路径 /api，由 Nginx 反代（推荐部署方式）
    npm run build
  else
    error "未检测到 npm，请先安装 Node.js 18+"
  fi
  [ -d "$DIST_DIR" ] || error "前端打包失败：dist 目录未生成"
  info "前端打包完成 → $DIST_DIR"
}

# ── 2. 启动容器 ──
deploy_containers() {
  cd "$BACKEND_DIR"
  info "构建并启动容器（首次较慢，需拉取 postgres/redis/minio 镜像）..."
  docker compose up -d --build
  info "等待服务健康检查..."
  sleep 8
  docker compose ps
}

# ── 3. 部署后自检 ──
post_check() {
  info "执行部署自检..."
  # 后端健康
  if curl -fsS http://localhost:8000/health >/dev/null 2>&1; then
    info "✓ 后端 API 健康 (http://localhost:8000/health)"
  else
    warn "✗ 后端 API 未响应，请查看日志：./deploy.sh --logs"
  fi
  # Nginx 前端
  if curl -fsS http://localhost/ >/dev/null 2>&1; then
    info "✓ 前端已可访问 (http://<服务器IP>/)"
  else
    warn "✗ Nginx 未响应，请检查 80 端口是否被占用"
  fi
  echo ""
  info "手机端访问：直接用浏览器打开 http://<服务器IP>/ 即可（同域反代，无需配置端口）"
}

# ── 主流程 ──
case "$ACTION" in
  deploy)
    check_docker
    build_frontend
    deploy_containers
    post_check
    ;;
  start-only)
    check_docker
    deploy_containers
    post_check
    ;;
  stop)
    cd "$BACKEND_DIR"
    info "停止所有容器..."
    docker compose down
    info "已停止"
    ;;
  logs)
    cd "$BACKEND_DIR"
    docker compose logs -f web3d-backend
    ;;
esac
