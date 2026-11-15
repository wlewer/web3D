# Web3D 平台部署手册（v1.0）

> 适用场景：将 Web3D（3D Gaussian Splatting 模型官网 + 后台管理系统）部署到客户服务器，供 PC 与手机端浏览器访问。
> 配套脚本：`deploy.sh` / `deploy.bat`（客户用，一键启动）、`build-offline.bat`（你方打包用）

## 两种交付方式（先选一个）

| 方式 | 说明 | 客户是否需源码 | 适用场景 |
|------|------|----------------|----------|
| **方式 A：源码部署** | 把整个项目代码传客户，客户机 `npm build` + `docker build` | ✅ 需要 | 客户能联网、需自行二次开发 |
| **方式 B：离线交付（推荐）** | 你方打包出镜像 tar + 前端 dist，客户**只拿产物**，运行 `deploy.bat` 一键启动 | ❌ 不需要 | **不暴露源码**、客户服务器可离线 |

> ✅ 本文档默认推荐**方式 B**：客户服务器上只有镜像 tar + 前端静态文件，**不含任何 .tsx / .py 源码**（源码已烘焙进 Docker 镜像层）。

---

## 一、客户服务器环境要求

### 1.1 硬件建议
| 项目 | 最低 | 推荐 |
|------|------|------|
| CPU | 2 核 | 4 核+ |
| 内存 | 4 GB | 8 GB+ |
| 磁盘 | 20 GB 可用 | 50 GB+（模型文件较大） |
| 带宽 | 10 Mbps | 50 Mbps+（3DGS 模型单文件可达百 MB 级） |

### 1.2 软件要求（客户只需装一个）
| 软件 | 要求 | 说明 |
|------|------|------|
| **Docker Engine** | 24.0+ | 容器运行时，唯一需客户安装的基础软件 |
| **Docker Compose** | v2（随 Docker 附带） | 多容器编排 |
| 操作系统 | Linux（Ubuntu 22.04 / CentOS 7+ 推荐） | Windows Server 也可（用 Docker Desktop） |

> ✅ **客户无需安装**：Python、Node.js、PostgreSQL、Redis、Nginx、MinIO —— 全部以 Docker 容器提供。

### 1.3 端口规划
| 端口 | 服务 | 说明 |
|------|------|------|
| 80 | Nginx（前端 + API 反代） | **对外唯一入口**，手机/PC 都访问它 |
| 443 | Nginx HTTPS | 可选，配置 SSL 后启用 |
| 8000 | 后端 API | 容器内通信，建议不要对外暴露 |
| 25432 / 26379 / 9000 / 9001 | PG / Redis / MinIO | 容器内通信，建议不对外暴露 |

---

## 二、方式 B：离线交付（推荐，不暴露源码）

### 2.0 整体流程

```
┌─ 你方 / 打包机（有源码、有 Docker）──────────────┐
│ 运行 build-offline.bat                            │
│   → npm build 前端                                │
│   → docker build 后端 + Nginx 镜像                │
│   → docker save 导出 *.tar                        │
│   → 复制 dist / 配置 / 脚本                       │
│   → 产出 release-offline\ 交付包                  │
└───────────────────────────────────────────────────┘
                      │ 压缩发客户（U盘/内网/网盘）
                      ▼
┌─ 客户服务器（只装了 Docker）─────────────────────┐
│ 解压 release-offline\                             │
│ 运行 deploy.bat（Win）或 ./deploy.sh（Linux）      │
│   → docker load 镜像 tar                          │
│   → 启动全部容器 → 自检                           │
│ 浏览器打开 http://服务器IP/ 即可                   │
└───────────────────────────────────────────────────┘
```

### 2.1 你方打包（一次性，生成交付包）

在开发机运行：

```bat
build-offline.bat
```

产出目录 `release-offline\`：

```
release-offline\
├─ deploy.bat / deploy.sh        ← 客户一键启动脚本
├─ backend\
│  ├─ docker-compose.offline.yml ← 离线编排（用 image 而非 build）
│  ├─ images\
│  │  ├─ web3d-backend.offline.tar   ← 后端镜像（含源码编译产物）
│  │  └─ web3d-nginx.offline.tar     ← Nginx 镜像（含前端 dist 挂载说明）
│  ├─ database\init_database.sql
│  └─ nginx\                        ← 配置 + ssl 目录（证书可选）
└─ src\web-frontend\dist\          ← 前端静态产物
```

将此目录**整体压缩**（zip / 7z）发给客户。**交付包不含源码**。

> 镜像体积：后端镜像通常几百 MB~1 GB，Nginx 较小。总包可能 1~3 GB，建议用 7z 分卷或走内网/U盘。

### 2.2 客户服务器部署（只需 Docker）

**Windows 客户：**

```bat
REM 1. 安装 Docker Desktop（https://www.docker.com/products/docker-desktop）
REM 2. 解压交付包到任意目录，例如 D:\web3d-release\
REM 3. 双击或在命令行运行：
deploy.bat            REM 自动 load 镜像 + 启动，约 1~3 分钟
deploy.bat --stop     REM 停止
deploy.bat --logs     REM 看后端日志
deploy.bat --reload   REM 更新交付包后重载镜像重启
```

**Linux 客户：**

```bash
# 1. 安装 Docker（一条命令）
curl -fsSL https://get.daocloud.io/docker | sh
systemctl enable --now docker

# 2. 上传并解压交付包
# 3. 赋予权限并部署
chmod +x deploy.sh
./deploy.sh              # 自动 load 镜像 + 启动
./deploy.sh --stop       # 停止
./deploy.sh --logs       # 看后端日志
./deploy.sh --reload     # 更新交付包后重载
```

### 2.3 方式 B 的 3 项交付前准备（你方做，不是客户做）

| 项 | 谁做 | 说明 |
|----|------|------|
| 改默认密码 | **你方** | 在 `docker-compose.offline.yml` 里改好密码再打包，客户无需改 |
| `stream_url` 内网 IP 迁移 | **你方** | 打包前把数据库里 `192.168.x.x` 改为相对路径/客户域名（见 §3.3） |
| 前端相对路径 | 已自动 | `build-offline.bat` 不设置 `VITE_API_BASE_URL`，前端走 `/api` 反代 |

> ✅ 方式 B 下，客户拿到的 `docker-compose.offline.yml` **已经是改好密码的版本**，客户零配置。

### 2.4 部署成功后访问

- **官网（PC/手机）**：`http://<服务器IP>/`
- **后台管理**：`http://<服务器IP>/admin/login`
- **API 健康**：`http://<服务器IP>/api/v1/settings/service-endpoints/public`

---

## 三、方式 A：源码部署（需给客户源码，可离线开发）

> 仅当客户要求自行二次开发时使用。客户需拿到完整项目代码。

### 3.1 Linux / macOS 服务器（推荐）

```bash
# 1. 安装 Docker（一条命令，国内镜像加速）
curl -fsSL https://get.daocloud.io/docker | sh
systemctl enable --now docker

# 2. 上传项目代码到服务器（整个 web3D 目录，含 backend/ 和 src/）

# 3. 赋予脚本执行权限并部署
chmod +x deploy.sh
./deploy.sh                 # 自动：打包前端 → 构建镜像 → 启动全部容器 → 自检

# 常用命令
./deploy.sh --no-build      # 仅重启容器（跳过前端打包，二次部署快）
./deploy.sh --stop          # 停止所有容器
./deploy.sh --logs          # 实时查看后端日志
```

### 3.2 Windows 服务器

```bat
deploy.bat            REM 完整部署
deploy.bat --no-build REM 仅启动（注意：方式 A 的 deploy.bat 仍含 build，见说明）
deploy.bat --stop     REM 停止
deploy.bat --logs     REM 日志
```

> ⚠️ 注意：根目录 `deploy.bat` / `deploy.sh` 现已统一为**方式 B 离线启动**。方式 A 源码部署请使用 `backend/docker-compose.yml` 配合手动 `docker compose up -d --build`，或后续另建 `deploy-source.bat`。

### 3.3 部署成功后访问
- **官网（PC/手机）**：`http://<服务器IP>/`
- **后台管理**：`http://<服务器IP>/admin/login`
- **API 健康**：`http://<服务器IP>/api/v1/settings/service-endpoints/public`

---

## 四、部署前必须处理的 3 件事（重要！）

> 方式 B 离线交付：这些事**由你方在打包前处理好**（密码改在 `docker-compose.offline.yml`，stream_url 迁移在数据库），客户零配置。方式 A 源码部署：由客户按下面步骤改。

### 4.1 ⚠️ 修改默认密码（安全）
`backend/docker-compose.offline.yml`（方式 B）或 `backend/docker-compose.yml`（方式 A）中所有密码为演示默认值，**上线前必须改**：
- `POSTGRES_PASSWORD`、`DATABASE_URL` 里的密码
- `REDIS_URL` 里的密码
- `SECRET_KEY`（≥32 位随机串）
- `MINIO_ROOT_PASSWORD`

改法：直接编辑对应 compose 文件的环境变量，然后 `./deploy.sh --reload`（方式 B）或 `--no-build`（方式 A）重启。

### 4.2 ⚠️ 前端打包时的 API 地址（已自动处理）
打包脚本**不设置** `VITE_API_BASE_URL`，前端打包后走相对路径 `/api`，由 Nginx 反代到后端。
- ✅ **推荐部署（前后端同域）**：直接部署，客户无需配置任何 IP，手机访问 `http://服务器IP/` 即可正常加载模型。
- 仅当客户要求**前后端分离部署**（前端挂 CDN、后端独立域名）时，才需登录后台 →「设置 → 部署访问地址」填写 `api_base_url`。

### 4.3 ⚠️ 模型 `stream_url` 内网 IP 迁移（关键，否则模型全挂）
开发阶段模型 `stream_url` 存的是你电脑内网 IP（如 `http://192.168.1.4:8000/generation-models/...`）。
部署到客户服务器后，手机访问客户域名会去连 `192.168.1.4:8000`（不存在）→ **模型无法加载**。

**上线前必须执行数据迁移**，把 `stream_url` 改为相对路径或客户域名：

```sql
-- 示例：把内网 IP 替换为相对路径（推荐，同域反代自动对）
UPDATE models
SET stream_url = REPLACE(stream_url, 'http://192.168.1.4:8000', '')
WHERE stream_url LIKE 'http://192.168.1.4:8000%';

-- 若客户有独立域名（如 https://model.example.com），则替换为：
-- UPDATE models SET stream_url = REPLACE(stream_url, 'http://192.168.1.4:8000', 'https://model.example.com');
```

> 迁移后：相对路径模型走 Nginx `/generation-models` 反代；绝对域名走客户域名直连。两者手机端均可用。

---

## 五、容器服务说明

| 容器名 | 镜像 | 作用 |
|--------|------|------|
| `web3d-nginx` | nginx:1.27-alpine | 反向代理 + 前端静态托管（80/443） |
| `web3d-backend` | 本地构建 | FastAPI 后端（:8000） |
| `web3d-postgres` | postgres:16-alpine | 主数据库 |
| `web3d-redis` | redis:7-alpine | 缓存/会话 |
| `web3d-minio` | minio/minio | 对象存储（模型/图片） |

前端静态文件通过 volume 挂载：`src/web-frontend/dist` → `/usr/share/nginx/html`
3D 查看器引擎（viewer26）已打包进后端镜像（`backend/static/`），无需额外挂载。

---

## 六、HTTPS（可选，生产建议）

1. 将证书放入 `backend/nginx/ssl/`（如 `fullchain.pem`、`privkey.pem`）
2. 在 `backend/nginx/nginx.conf` 的 server 块启用 443 + SSL（取消注释相关行）
3. 重启：`./deploy.sh --reload`（方式 B）或 `--no-build`（方式 A）

或使用 Let's Encrypt 自动证书（nginx.conf 已预留 certbot 目录）。

---

## 七、备份与恢复

### 备份
```bash
# 数据库（方式 B 用 offline compose）
docker compose -f backend/docker-compose.offline.yml exec web3d-postgres \
  pg_dump -U web3d_user web3d > backup_$(date +%Y%m%d).sql

# 模型文件（挂载卷）
docker volume ls | grep web3d_   # 找到数据卷，用 docker run --rm -v 卷 备份
```

### 恢复
```bash
docker compose -f backend/docker-compose.offline.yml exec -T web3d-postgres \
  psql -U web3d_user web3d < backup_20260101.sql
```

---

## 八、常见问题排查

| 现象 | 原因 | 解决 |
|------|------|------|
| Nginx 起不来 / 前端白屏 | `dist/` 未生成（脚本跳过打包或打包失败） | 检查 `src/web-frontend/dist` 是否存在，重跑 `./deploy.sh` |
| 模型加载转圈/404 | `stream_url` 仍是内网 IP | 执行 §3.3 SQL 迁移 |
| 手机端模型打不开 | 同域反代未生效 / 未走相对路径 | 确认前端打包未设 `VITE_API_BASE_URL` |
| 后端 API 500 | 数据库未就绪 / 密码不符 | `./deploy.sh --logs` 看报错；核对 §4.1 密码 |
| 80 端口被占用 | 服务器已有 Nginx/Apache | 停掉占用服务，或修改 docker-compose 端口映射 |
| 上传大文件失败 | Nginx `client_max_body_size` 限制 | nginx.conf 已设 100M，如需更大请调大 |
| 方式 B：`docker load` 慢/失败 | tar 损坏或不完整 | 重新生成 `release-offline\backend\images\*.tar` 后重发 |
| 方式 B：镜像不存在 | 没先 load 直接 up | 确保先运行 `deploy.bat`（脚本会自动 load） |

---

## 九、部署检查清单（上线前逐项确认）

### 方式 B（离线交付，推荐）由你方确认
- [ ] 已运行 `build-offline.bat` 生成 `release-offline\` 交付包
- [ ] 交付包含 `backend/images/*.tar` 与 `src/web-frontend/dist/`
- [ ] 已在 `docker-compose.offline.yml` 改好所有默认密码
- [ ] 已执行 `stream_url` 内网 IP 迁移 SQL（数据库里）
- [ ] 前端打包未设置 `VITE_API_BASE_URL`（走相对路径）
- [ ] 客户服务器只装了 Docker，解压后 `deploy.bat` 自检通过
- [ ] 手机 + PC 各访问一次官网确认模型可加载
- [ ] （可选）已配置 HTTPS 证书
- [ ] 已交代客户备份命令（数据库 + 模型卷）

### 方式 A（源码部署）由客户确认
- [ ] 客户服务器已装 Docker + Compose
- [ ] 已修改 docker-compose.yml 所有默认密码
- [ ] 已执行 `stream_url` 内网 IP 迁移 SQL
- [ ] 前端打包未设置 `VITE_API_BASE_URL`（走相对路径）
- [ ] `./deploy.sh` 自检通过后，手机 + PC 各访问一次官网确认模型可加载
- [ ] （可选）已配置 HTTPS 证书
- [ ] 已做数据库 + 模型文件备份
