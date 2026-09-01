# Web3D 项目环境搭建文档（ENV_SETUP）

> 用途：把整个代码项目迁移到另一台电脑时，按本文档安装运行环境。
> 最后核对：2026-08-30（基于仓库实际配置：根 `package.json` / `src/web-frontend/package.json` / `backend/requirements.txt` / `backend/docker-compose.yml` / `.npmrc` / `.env.example`）

---

## 1. 技术栈一览

| 层 | 技术 | 版本要求 | 端口 |
|----|------|---------|------|
| 前端 | React 18 + TypeScript + Vite 8 + AntD 5 + Zustand | Node **20 LTS+**（Vite 8 要求 20.19+/22.12+，不支持 18） | dev `5173` |
| 后端 | FastAPI + SQLAlchemy 2.0 async（uvicorn） | Python **3.12** | `8000` |
| 转换服务 | Node（splat-convert-service：express + playcanvas） | Node 20+ | `3001` |
| 数据库 | PostgreSQL 16（asyncpg 驱动） | 16-alpine | `25432`(映射) |
| 缓存 | Redis 7（TaskStore 持久化） | 7-alpine | `26379`(映射) |
| 对象存储 | MinIO | latest | `9000`/`9001` |
| 部署 | Docker Compose（nginx 统一入口） | Docker 24+ | `80`/`443` |
| 训练 | OpenSplat CPU 训练（COLMAP SfM → openSplat → PLY） | Docker + colmap:cpu / opensplat:cpu 镜像 | 容器内跑 |

> 开发态端口：前端 `5173`、后端 `8000`、转换服务 `3001` 直接原生运行（方案 A）；表中 `80/443` 与 `25432/26379/9000/9001` 仅为 Docker 部署/数据服务的映射端口。

---

## 2. 前置依赖

> 区分两类：**「开发必装」**（日常前后端/转换服务开发都要）与 **「按需」**（仅做特定功能时才需要）。

### 开发必装（4 个核心运行时）
| 运行时 | 用途 | 版本 / 说明 |
|--------|------|------------|
| **Node.js** | 前端 dev + splat-convert-service | 20 LTS 或 22 LTS（Vite 8 不支持 18） |
| **Python** | 后端 FastAPI + AI 生成 | 3.12.x（虚拟环境 `.venv312` / `.venv`） |
| **Docker** | 托管 PostgreSQL / Redis / MinIO（开发态基础设施） | Docker 24+ / Compose v2 |
| **Git** | 克隆仓库 | — |

### 按需（按功能开启）
| 运行时 | 用途 | 何时需要 |
|--------|------|---------|
| **OpenSplat CPU 训练镜像** | 3DGS 重建（COLMAP→openSplat→PLY） | 仅做 OpenSplat 训练功能时（见 2.5） |

> 本项目四类核心运行时：**Python（后端 + AI 生成）**、**Node.js（前端 + 转换服务）**、**Docker（数据库 / 缓存 / OpenSplat 训练）**、**OpenSplat CPU 训练镜像（3DGS 重建，按需）**。

---

### 2.1 Node.js + npm（必装）
- 安装 **Node.js 20.19+ 或 22.12+**（Vite 8 强制要求，Node 18 已 EOL 不可用；20.19/22.12 是 Vite 8 下限）。
- npm 随 Node 自带（项目用 npm workspaces，禁止用 pnpm）。
- 根目录 `.npmrc` 已强制走 npmmirror 镜像 + `legacy-peer-deps=true`，**安装时不要覆盖它**。
- ⚠️ **原生依赖（踩坑点）**：根 `package.json` 含 `canvas`(node-canvas) 与 `sharp`，二者是原生模块，干净机器 `npm install` 可能失败：
  - `canvas`(node-canvas) 需要 Cairo / Pango / libjpeg / libgif / librsvg 系统库：
    - **Ubuntu/Debian**：`sudo apt-get install -y libcairo2-dev libjpeg-dev libpango1.0-dev libgif-dev librsvg2-dev`
    - **macOS**：`brew install pkg-config cairo pango libpng jpeg giflib librsvg`
    - **Windows**：node-canvas 3.x 自带预编译二进制，一般直接装；若失败需装 [GTK3 运行时](https://github.com/Automattic/node-canvas/wiki/Installation:-Windows)
  - `sharp` 通常走 npm 预编译二进制（无需系统库），装不上时加 `--include=optional` 或确认镜像含预编译包。
- ⚠️ **Playwright（根 devDependency，仅跑 e2e 测试需要）**：`npm install` 只装包，浏览器需另行下载：
  ```bash
  npx playwright install chromium        # 跑前端 e2e 测试前执行
  # Linux 可能还需：npx playwright install-deps
  ```
  > 日常前后端开发不跑测试可跳过；CI / 测试机必须装。

### 2.2 Python 3.12（必装）
- 建议用 `pyenv` 或官方安装包装 **Python 3.12.x**（后端 `backend/Dockerfile` 同样基于 python:3.12-slim，版本要对应）。
- 创建虚拟环境：项目内约定 `.venv312`（Windows）或 `.venv`（Linux）。
- 若 `pip install -r requirements.txt` 时个别包需本地编译（如 `bcrypt` / `cryptography` / `psycopg2-binary` 缺失预编译轮），Linux 需 `sudo apt-get install -y gcc python3-dev`；`numpy<2.0.0` 是 Python 3.12 兼容约束（requirements.txt 已锁定）。
- ⚠️ **后端运行期系统依赖（踩坑点）**：
  - `opencv-python==4.9.0.80` 导入时需要 `libGL.so.1`：无头 Linux（服务器/容器）需 `sudo apt-get install -y libgl1 libglib2.0-0`；本机桌面（Win/Mac）一般有，可忽略。
  - 媒体/视频处理（video→帧）依赖 ffmpeg：Win/Mac 一般随 OpenCV 自带解码；若做视频转场景等功能且后端调用系统 ffmpeg，需 `sudo apt-get install -y ffmpeg`（Win 装 ffmpeg 并加入 PATH，macOS `brew install ffmpeg`）。
  - `pymeshlab` / `pyglet`（离屏缩略图渲染）在无头环境可能需 mesa GL（`libgl1-mesa-glx` / `mesa-utils`），本地桌面开发通常无需。
- 专用依赖文件：`backend/requirements-gpu.txt` / `requirements-cpu.txt` 是带 AI 生成模块（Hunyuan3D-2 / SF3D / InstantMesh 等）的扩展清单；日常开发用 `requirements.txt` 即可，`pip install -r requirements-gpu.txt` 仅在做真实 AI 生成且机器满足 CUDA/显存时。

### 2.3 Docker（必装：开发态基础设施 / 部署）
- 开发态**必须**用 Docker 跑 PostgreSQL / Redis / MinIO（推荐 `docker-compose.data-only.yml`，见 4A.4）；也可本机直接装这三个服务，但不推荐。
- 完整部署（方案 B）同样需要 Docker + Compose v2。

### 2.4 Git（必装，若从仓库克隆）
- 仓库用 npm workspaces（根 `package.json` 的 workspaces = `["src/web-frontend", "mobile-apps/capacitor-app"]`），两个目录均存在，`npm install` 会一并安装。
- **本仓库当前没有 git submodule**（无 `.gitmodules`），克隆后**无需**执行 `git submodule update`；若未来引入 submodule，再执行 `git submodule update --init --recursive`。
- 注意：`.codebuddy/` 是项目数据目录，迁移时一并带走（含 memory 与自动化配置）。
- 另：`mobile-apps/miniprogram/` 是微信小程序（独立工具链，不在 npm workspace 内），仅做小程序时需微信开发者工具，不影响 Web 开发。

### 2.5 OpenSplat 训练镜像（3DGS 重建，按需）

> **仅当开发/测试 OpenSplat 训练功能时才需要**；不做此项功能的日常前后端开发可跳过本节（后端未设 `OPENSPLAT_REAL=1` 时自动走 mock 占位，不影响其他功能）。

- OpenSplat 是 C++ 训练程序（COLMAP SfM + openSplat 高斯泼溅训练），**不在宿主机直接编译运行，而是跑在 Docker 容器内**，由后端 `train_pipeline.py` 通过 `docker run --rm` 自动拉起。
- 底座统一：Ubuntu 22.04 / glibc 2.35 / Python 3（colmap 底座自带）。
- 触发开关：后端 `OPENSPLAT_REAL=1` 走真实训练（否则 mock 占位）；CPU 默认迭代 `7000`，GPU `30000`（可用 `OPENSPLAT_ITERS` 覆盖）。
- 镜像优先级：后端 `device=gpu` 且存在 `opensplat:cuda` 镜像才走 GPU，否则**自动回退 CPU**（`train_pipeline.py` 逻辑）。

#### OpenSplat 镜像族一览（vendors/openSplat/）
| 镜像 tag | Dockerfile | 基础 | 离线资源 | 用途 |
|----------|-----------|------|---------|------|
| `colmap:cpu` | `validation/Dockerfile.colmap.cpu` | ubuntu:22.04 + apt 装 colmap 3.7 | 无（纯 apt，含国内源加速） | SfM 前置（CPU，**任何机器都要**） |
| `opensplat:cpu` | `Dockerfile.cpu` | `colmap:cpu` | `libtorch.zip`（libtorch 2.2.1 **CPU** 版，约 **175MB**，放入构建上下文） | 训练（CPU，无 GPU 机器） |
| `opensplat:cuda-base` | `Dockerfile.base` | ubuntu:22.04 | CUDA 12.1.1 deb(3.1G) + libtorch cu121 zip(2.4G) + `cuda-ubuntu2204.pin`（放 `D:/docker/`） | 基础层：装 CUDA + libtorch |
| `opensplat:cuda` | `Dockerfile.cuda-local` | `opensplat:cuda-base` | 继承 base | 训练（GPU，需 nvidia-container-toolkit） |
| `web3d-opensplat:cpu` | = `opensplat:cpu` 改名 | — | — | 离线交付后端底座（`backend/Dockerfile.train` 用，需 `docker tag opensplat:cpu web3d-opensplat:cpu`） |
| `opensplat:rocm` / `opensplat:rocm6` | `Dockerfile.rocm` / `Dockerfile.rocm6` | AMD ROCm | — | 可选：AMD GPU 训练 |

> ⚠️ **路径纠正**：`colmap:cpu` 的 Dockerfile 在 `vendors/openSplat/validation/Dockerfile.colmap.cpu`（**不在** `vendors/openSplat/` 根目录），build 时必须用 `-f validation/Dockerfile.colmap.cpu`。
> CPU / GPU 版 libtorch 体积差异很大：**CPU ≈175MB**，**CUDA(cu121) ≈2.4GB**，别混用（CPU 版必须用 CPU 包，否则 `find_package(Torch)` 会因 Caffe2 强制要 CUDA toolkit 而失败，见 `Dockerfile.cpu` 注释）。

#### 构建命令（CPU 机器 / 无 GPU）
```bash
cd vendors/openSplat

# 1) 构建 colmap:cpu（注意路径在 validation/ 子目录）
docker build -f validation/Dockerfile.colmap.cpu -t colmap:cpu .

# 2) 构建 opensplat:cpu（需 libtorch.zip（CPU 版）已在当前目录）
docker build -f Dockerfile.cpu -t opensplat:cpu .

# 离线交付后端镜像时再打一个别名（Dockerfile.train 底座）
docker tag opensplat:cpu web3d-opensplat:cpu
```

#### 构建命令（GPU 机器 / 客户 GPU 服务器）
```bash
cd vendors/openSplat
# 准备 D:/docker/ 离线资源：cuda deb(3.1G) + cuda-ubuntu2204.pin + libtorch cu121 zip(2.4G)
# 一键离线构建（产物 opensplat:cuda-base + opensplat:cuda）：
bash build_gpu_local.sh
# 或在线构建（需能访问 developer.download.nvidia.com + download.pytorch.org）：
# docker build -t opensplat:cuda -f Dockerfile .

# 仅 opensplat 走 GPU；colmap 仍用 CPU 版即可（train_pipeline 默认 colmap:cpu）
# 验证 GPU 可用：
docker run --rm --gpus all nvidia/cuda:12.1.1-base nvidia-smi
```
> GPU 运行前置：**NVIDIA GPU + 驱动 + `nvidia-container-toolkit`**（让容器访问 GPU）；构建只需 nvcc，不需真 GPU。GPU 镜像约 6–8GB，导出用 `docker save opensplat:cuda | gzip > opensplat_cuda.tar.gz`。

#### 离线交付 / 免构建（迁移到无网机器）
```bash
# 源机导出
docker save colmap:cpu opensplat:cpu | gzip > opensplat_cpu.tar.gz
# 目标机导入（免构建）
docker load -i opensplat_cpu.tar.gz
docker images | grep -E "opensplat|colmap"   # 确认 colmap:cpu + opensplat:cpu 存在
```
> 构建/校验脚本：`build_gpu_local.sh`（GPU 离线）、`check-build.sh`（校验）。详细 GPU 下载地址与部署见 `docs/06-部署文档/OpenSplat-GPU镜像构建与部署参考-v1.0.md`。

---

### 2.6 其余 Docker 镜像（部署 / 可选 vendor 工具，非核心开发必需）

开发日常（原生前端+后端+转换服务）只需要 §2.3 的数据服务镜像；以下镜像用于**完整部署**或**特定算法功能**，按需构建：

| 镜像 / 服务 | Dockerfile / compose | 基础 | 用途 | 是否核心 |
|------------|---------------------|------|------|---------|
| `web3d-backend` | `backend/Dockerfile` | python:3.12-slim | 后端容器化部署 | 部署用 |
| `web3d-backend:offline` | `backend/Dockerfile.train` | `web3d-opensplat:cpu` | 离线交付（后端+训练同容器） | 离线交付用 |
| `web3d-nginx` | `backend/nginx/Dockerfile.nginx` | nginx | 反向代理/HTTPS 统一入口 | 部署用 |
| splat-convert-service | `services/splat-convert-service/Dockerfile` | node:current-alpine | 转换服务容器化 | 部署用 |
| editor | `src/editor/Dockerfile`（同 `vendors/editor/`） | — | 零代码设计器容器化 | 可选 |
| rembg（抠图） | `vendors/rembg/Dockerfile` (+ `Dockerfile_nvidia_cuda_cudnn_gpu`) | — | 背景移除，CPU/GPU 两版 | 可选 vendor |
| segment-anything-2 | `vendors/segment-anything-2/docker-compose.yaml` | — | 图像分割 | 可选 vendor |
| vid2scene | `vendors/vid2scene/docker-compose.yaml` | — | 视频转场景 | 可选 vendor |
| LichtFeld-Studio | `vendors/LichtFeld-Studio/docker/Dockerfile` | — | 光场/全息查看 | 可选 vendor |

> 核心开发链路 = Node + Python + Docker(数据服务) + [OpenSplat 镜像(按需)]；上述 vendor 工具仅在用到对应算法时才需要，不阻塞日常开发。

---

## 3. 数据目录（运行时需要，可空目录）

这些目录后端会读写，首次运行前创建即可（模型资产 `models/` 若已随项目拷贝则保留，否则为空）：

```
web3D/
├── models/        # 模型库（开发态真实资产，130+ 文件；完整约 37GB）
├── previews/      # 预览图
├── uploads/       # 上传临时文件
├── logs/          # 运行日志
└── backend/static/  # 静态资源（viewer26 / covers / 等，已在仓库内）
```

> 如果用 Docker 完整部署，这三个目录通过 `docker-compose.yml` 的 volumes 挂进容器（`../models` `/../previews` `/../uploads` `/../logs`），需与 `backend/` 同级。

---

## 4. 安装步骤

### 方案 A：本地开发（推荐日常开发，原生后端 + Vite dev）

#### 4A.1 前端依赖
```bash
# 项目根目录
npm install            # npm workspaces 会安装 src/web-frontend 等 workspace 依赖
```
> 根 `package.json` 的 workspaces = `["src/web-frontend", "mobile-apps/capacitor-app"]`，依赖统一 hoist 到根 `node_modules`。
> ⚠️ 若 `npm install` 报 `canvas` / `sharp` 编译错误（如 `Cairo was not found`）→ 先装系统库（见 2.1 原生依赖），再重跑 `npm install`。
> 跑 e2e 测试前：`npx playwright install chromium`（见 2.1）。

#### 4A.2 后端依赖
```bash
cd backend
python -m venv .venv312        # 或 .venv
source .venv312/bin/activate    # Windows: .venv312\Scripts\activate
pip install -r requirements.txt
```
> `requirements.txt` 已锁定全部版本；Redis 客户端 `redis[hiredis]`、PostgreSQL 驱动 `asyncpg`/`psycopg2-binary` 都包含在内。
> 如需 GPU 训练模块（Hunyuan3D-2 / SF3D / InstantMesh），按需取消注释 `requirements.txt` 中对应模块的依赖（需 CUDA 11.8+ / 显存 8-9GB）。

#### 4A.3 转换服务依赖
```bash
cd services/splat-convert-service
npm install
```

#### 4A.4 基础设施（PostgreSQL / Redis / MinIO）
方式一（Docker，推荐）：
```bash
cd backend
docker compose -f docker-compose.data-only.yml up -d   # 仅起 pg/redis/minio，不起后端
```
方式二（本机安装）：自行安装 PostgreSQL 16 + Redis 7 + MinIO，并对照 5.2 的 `DATABASE_URL` / `REDIS_URL` / `MINIO_*` 填连接串。
> MinIO 是**可选**的：开发若不需要对象存储上传，可不起 MinIO，并在 `backend/.env` 设 `MINIO_ENDPOINT=""`，后端自动走 Mock 存储（其他功能不受影响）。

#### 4A.5 启动
```bash
# 终端1：后端
cd backend && source .venv312/bin/activate
uvicorn app.main:app --host 0.0.0.0 --port 8000 --reload

# 终端2：前端
cd src/web-frontend && npm run dev          # http://localhost:5173

# 终端3：转换服务
cd services/splat-convert-service && npm start
```
> ⚠️ 开发态端口铁律：跑 dev(5173) 前**确认没有容器抢占 8000**（若 `docker ps` 有 `web3d-backend` 容器，先 `docker stop web3d-backend`，否则前端会读到交付包副本导致 404）。

#### 4A.6 OpenSplat 训练镜像（按需：仅做 3DGS 重建功能时）
```bash
cd vendors/openSplat
# ⚠️ colmap 的 Dockerfile 在 validation/ 子目录
docker build -f validation/Dockerfile.colmap.cpu -t colmap:cpu .
docker build -f Dockerfile.cpu -t opensplat:cpu .   # 需 libtorch.zip(CPU版,~175MB)在目录内
docker images | grep -E "opensplat|colmap"           # 确认两个镜像存在
```
- 后端 `OPENSPLAT_REAL=1` 时，训练任务会自动 `docker run --rm` 这两个镜像；镜像缺失则训练失败。
- GPU 机器加速：准备 `D:/docker/` 离线资源后 `bash build_gpu_local.sh`（产出 `opensplat:cuda-base` + `opensplat:cuda`）；运行时后端自动检测并切换，colmap 仍用 CPU 版即可。
- 离线迁移免构建：源机 `docker save colmap:cpu opensplat:cpu | gzip > opensplat_cpu.tar.gz`，目标机 `docker load`。

---

### 方案 B：Docker 完整部署（生产 / 离线交付）

```bash
cd backend
docker compose up -d --build
```
- 起全部服务：web3d-backend / web3d-postgres / web3d-redis / web3d-minio / web3d-nginx
- 前端需先构建：`cd src/web-frontend && npm run build`（产出 `dist/` 由 nginx 挂载）
- 访问 `http://localhost`（nginx 80 入口）

> 离线交付见 `release-offline/`（`build-offline.bat` / `deploy.bat`），不在本环境文档范围。

---

## 5. 配置文件（.env）

### 5.1 根 `.env`（前端 / AI 生成 / LLM 配置）
- 模板见 `.env.example`，复制为 `.env` 后填真实值。
- 谁读它：**前端 Vite**（构建期注入）+ **后端 AI/混元3D 模块**（`backend/app/api/v1/experimental.py` 启动时 `load_dotenv(根.env, override=True)`，优先用根 `.env` 的 `HUNYUAN3D_*` / `AI_*`）。
- 关键项：
  - `HUNYUAN3D_MODE=cloud`（真实调用腾讯混元3D）或 `mock`（演示）
  - `HUNYUAN3D_SECRET_ID` / `HUNYUAN3D_SECRET_KEY`（腾讯云 CAM）
  - `AI_LLM_ENABLED=1` + `AI_ALIYUN_API_KEY`（视觉大模型，img2threejs / OpenSplat 辅助渲染用）
- ⚠️ 若根 `.env` 留 `your_secret_id_here` 占位符，混元3D 会走 mock，生成无真实模型。

### 5.2 backend `.env`（后端运行配置）
> ⚠️ **后端 .env 加载逻辑（易踩坑）**：`backend/app/main.py` 默认 `load_dotenv()` 加载的是**进程 CWD 的 `.env`**（即从 `backend/` 启动 uvicorn 时读 `backend/.env`）；pydantic `Settings.env_file=".env"` 同样读 CWD。而 `experimental.py` 会**再用根 `.env` override** 一次 AI 密钥。
> 结论：**最稳妥做法是两份 `.env` 都填好关键值**——`backend/.env`（DB/Redis/MinIO/SECRET_KEY/LLM_KEY_ENCRYPTION_KEY 等运行配置）+ 根 `.env`（AI 生成密钥）。缺哪份都可能让对应功能走默认值/mock。

- 仓库已提供 `backend/.env.example` 模板：`cp backend/.env.example backend/.env` 后填真实值。
- 完整后端环境变量清单（含默认与说明）：

  | 变量 | 默认 | 说明 / 开发建议 |
  |------|------|----------------|
  | `DATABASE_URL` | `sqlite+aiosqlite:///.../web3d.db` | 留默认(SQLite)即可跑；用 Docker pg 时改 `postgresql+asyncpg://web3d_user:web3d_password_2025@localhost:25432/web3d` |
  | `REDIS_URL` / `REDIS_ENABLED` | `redis://localhost:6379/0` / `False` | 开发可关(`False`，TaskStore 退内存)；用 Docker redis 时 `REDIS_ENABLED=true` + `localhost:26379` |
  | `SECRET_KEY` | 空 | **必填≥32位随机串**（生产非 DEBUG 模式启动会校验，否则报错） |
  | `LLM_KEY_ENCRYPTION_KEY` | 空 | **必填且固定**（P0）：LLM 模型密钥用 Fernet 加密存储，此 key 不固定则重启后密文无法解密 |
  | `MINIO_ENDPOINT` | `http://localhost:9000` | 用 Docker minio 时即此默认；**不跑 MinIO 则设为空 `""` → 自动走 Mock 存储**（对象上传功能不可用但后端能启动） |
  | `MINIO_ACCESS_KEY` / `MINIO_SECRET_KEY` | `minioadmin` / `minioadmin` | 对应 data-only compose 默认值 |
  | `MINIO_SECURE` / `MINIO_BUCKET_MODELS` / `MINIO_BUCKET_THUMBNAILS` | `False` / `web3d-models` / `web3d-thumbnails` | 桶由后端自动创建（`_ensure_bucket_exists`），无需手建 |
  | `HUNYUAN3D_MODE` / `HUNYUAN3D_SECRET_ID` / `HUNYUAN3D_SECRET_KEY` | `mock` / 空 | 真实生成需 `cloud` + 真实密钥（建议根 `.env` 也填，因 experimental 模块优先读根） |
  | `AI_LLM_ENABLED` / `AI_ALIYUN_API_KEY` | `True` / 空 | 视觉大模型（img2threejs 等），空则相关 AI 顾问不可用 |
  | `GENERATION_MODE` | `mock` | `mock`/`cpu`/`gpu`；非 mock 需对应模型权重 |
  | `NODE_SERVICE_URL` | `http://localhost:3001` | splat-convert-service 地址（转换服务需在跑） |
  | `OPENSPLAT_REAL` | 未设 | 设 `1` 走真实 OpenSplat 训练（需镜像，见 2.5），否则 mock 占位 |
  | `PROJECT_ROOT` | 自动推算 | 一般**无需手填**（config.py 按 `__file__` 自动定位项目根）；仅 Docker/特殊布局才覆盖 |
  | `DEBUG` / `ENVIRONMENT` | `True` / `development` | 开发保持默认；生产必须 `DEBUG=False` 且 `SECRET_KEY` 合规 |

- 开发态若用 Docker 起的 pg/redis，地址用 `localhost:25432` / `localhost:26379`；若用容器网络内部名则用 `web3d-postgres:5432` / `web3d-redis:6379`。

---

## 6. 验证清单

| 检查项 | 命令 / 现象 | 预期 |
|-------|-----------|------|
| 前端构建 | `cd src/web-frontend && npm run typecheck` | tsc 零红线 |
| 前端 dev | 打开 `http://localhost:5173` | 正常加载 |
| 后端 health | `curl http://localhost:8000/health` | 返回 200 |
| 转换服务 | `curl http://localhost:3001/health`(若有) | 正常 |
| DB 连接 | 后端日志无 `connection refused` | pg/redis 连上 |
| 模型加载 | 打开一个 splat 模型 | 3D 正常渲染 |
| AI 生成 | 跑一次混元3D 生成 | 返回真实 GLB（非 mock） |
| .env 必填项 | 检查 `backend/.env` | `SECRET_KEY`(≥32位) + `LLM_KEY_ENCRYPTION_KEY` 已填（否则启动报错/密文不可解密） |
| MinIO（用对象存储时） | `curl http://localhost:9000/minio/health/live` | 200（若不用则 `MINIO_ENDPOINT=""` 走 mock，此项可跳过） |
| OpenSplat 镜像 | `docker images \| grep -E "opensplat\|colmap"` | 列出 `colmap:cpu` + `opensplat:cpu`（训练功能需） |
| OpenSplat 训练 | 提交一次图片训练任务（OPENSPLAT_REAL=1） | 产出 `models/opensplat/<uid>.ply` |

---

## 7. 常见问题

1. **`npm install` 慢/超时** → 确认根 `.npmrc` 的 `registry=https://registry.npmmirror.com` 未被覆盖；国内必须走镜像。
2. **Vite 报 Node 版本错误** → 升级 Node 到 20 LTS+（Vite 8 不支持 18）。
3. **后端 `ImportError` / 缺少模块** → 确认激活了正确的 venv 且 `pip install -r requirements.txt` 成功；`numpy<2.0.0` 是 Python 3.12 兼容约束。
4. **模型/封面 404** → 确认 `models/`、`previews/`、`uploads/`、`logs/` 目录存在且与 `backend/` 同级；Docker 部署确认 volumes 挂载正确。
5. **开发态前端读不到模型** → 检查 8000 端口是否被交付包容器抢占（见 4A.5 铁律），`docker stop web3d-backend`。
6. **混元3D 返回空壳/示例** → 根 `.env` 的 `HUNYUAN3D_MODE` 是否为 `cloud` 且密钥已填真实值；改完需重启后端。
7. **Redis 相关报错** → `REDIS_ENABLED=false` 可临时关闭（TaskStore 退化为内存），但生产必须开。
8. **OpenSplat 训练失败 / 找不到镜像** → `docker images | grep -E "opensplat|colmap"` 确认 `colmap:cpu` + `opensplat:cpu` 已构建（见 4A.6）；`OPENSPLAT_REAL=1` 才走真实训练，否则 mock 占位。CPU 版需 `libtorch.zip` 在 `vendors/openSplat/` 构建上下文内。
9. **OpenSplat 训练极慢** → CPU 模式默认 7000 迭代本就比 GPU(30000) 慢数倍；有 GPU 机器构建 `opensplat:cuda` 后后端自动切换（见 2.5）。
10. **Docker 构建镜像报 CUDA / Caffe2 错误** → CPU 版必须用 `Dockerfile.cpu` + libtorch CPU 预编译包（见 2.5 注释），不要用 `pip install torch`（会带 CUDA 运行时导致 find_package 失败）。
11. **后端启动报 SECRET_KEY 校验失败** → 生产(`DEBUG=False`)要求 `SECRET_KEY` ≥32 位且非默认值；开发可保持 `DEBUG=True` 或填合规 key。
12. **LLM 模型密钥保存后重启变无效 / 解密报错** → `backend/.env` 的 `LLM_KEY_ENCRYPTION_KEY` 必须填**固定值**且重启不变（Fernet 加密，随机 key 会导致历史密文无法解密，P0 铁律）。
13. **对象上传 500 / MinIO 连接错误** → MinIO 未起（data-only compose 含 minio，确认在跑）；若开发不想用对象存储，把 `MINIO_ENDPOINT=""` 让后端走 Mock 存储即可启动。
14. **`cv2` 导入报 `libGL.so.1: cannot open shared object file`** → 无头 Linux 缺 GL 库：`sudo apt-get install -y libgl1 libglib2.0-0`（镜像/容器部署必装）。
15. **混元3D 仍是 mock** → 除根 `.env` 的 `HUNYUAN3D_MODE=cloud`+密钥外，`experimental.py` 优先读根 `.env`；同时确认 `backend/.env` 也填了对应值（两份 .env 都填最稳，见 5.2）。

---

## 8. 与「GitHub 能力后台功能」的关系

本文档是**环境搭建**说明（回答"搬到另一台电脑需要什么环境"）。
关于"后台加一个专门用 GitHub 能力的功能是否需要大模型 API"：
- **基础版（GitHub 情报聚合：定时抓 trending / 按项目关键词筛选项目 / 生成方案文档）不需要 LLM**，纯 GitHub Search API + 规则过滤即可，详见 `docs/11-github/github-trending-analysis.md`。
- 仅当要做"LLM 智能相关性评判 + 自动写方案文案"时才需调大模型（可用 `AI_ALIYUN_API_KEY` 等现有配置）。
