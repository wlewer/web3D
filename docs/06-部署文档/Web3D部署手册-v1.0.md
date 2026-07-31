# Web3D 平台部署手册（v1.0）

> 适用场景：将 Web3D（3D Gaussian Splatting 模型官网 + 后台管理系统）部署到客户服务器，供 PC 与手机端浏览器访问。
> 配套脚本：`deploy.sh`（Linux/macOS）、`deploy.bat`（Windows）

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

## 二、一键部署步骤

### 2.1 Linux / macOS 服务器（推荐）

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

### 2.2 Windows 服务器

```bat
deploy.bat            REM 完整部署
deploy.bat --no-build REM 仅启动
deploy.bat --stop     REM 停止
deploy.bat --logs     REM 日志
```

### 2.3 部署成功后访问
- **官网（PC/手机）**：`http://<服务器IP>/`
- **后台管理**：`http://<服务器IP>/admin/login`
- **API 健康**：`http://<服务器IP>/api/v1/settings/service-endpoints/public`

---

## 三、部署前必须处理的 3 件事（重要！）

### 3.1 ⚠️ 修改默认密码（安全）
`backend/docker-compose.yml` 中所有密码为演示默认值，**上线前必须改**：
- `POSTGRES_PASSWORD`、`DATABASE_URL` 里的密码
- `REDIS_URL` 里的密码
- `SECRET_KEY`（≥32 位随机串）
- `MINIO_ROOT_PASSWORD`

改法：直接编辑 `backend/docker-compose.yml` 对应环境变量，然后 `./deploy.sh --no-build` 重启。

### 3.2 ⚠️ 前端打包时的 API 地址（已自动处理）
部署脚本**不设置** `VITE_API_BASE_URL`，前端打包后走相对路径 `/api`，由 Nginx 反代到后端。
- ✅ **推荐部署（前后端同域）**：直接 `./deploy.sh`，客户无需配置任何 IP，手机访问 `http://服务器IP/` 即可正常加载模型。
- 仅当客户要求**前后端分离部署**（前端挂 CDN、后端独立域名）时，才需登录后台 →「设置 → 部署访问地址」填写 `api_base_url`。

### 3.3 ⚠️ 模型 `stream_url` 内网 IP 迁移（关键，否则模型全挂）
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

## 四、容器服务说明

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

## 五、HTTPS（可选，生产建议）

1. 将证书放入 `backend/nginx/ssl/`（如 `fullchain.pem`、`privkey.pem`）
2. 在 `backend/nginx/nginx.conf` 的 server 块启用 443 + SSL（取消注释相关行）
3. 重启：`./deploy.sh --no-build`

或使用 Let's Encrypt 自动证书（nginx.conf 已预留 certbot 目录）。

---

## 六、备份与恢复

### 备份
```bash
# 数据库
docker compose -f backend/docker-compose.yml exec web3d-postgres \
  pg_dump -U web3d_user web3d > backup_$(date +%Y%m%d).sql

# 模型文件（挂载卷）
docker volume ls | grep web3d_   # 找到数据卷，用 docker run --rm -v 卷 备份
```

### 恢复
```bash
docker compose -f backend/docker-compose.yml exec -T web3d-postgres \
  psql -U web3d_user web3d < backup_20260101.sql
```

---

## 七、常见问题排查

| 现象 | 原因 | 解决 |
|------|------|------|
| Nginx 起不来 / 前端白屏 | `dist/` 未生成（脚本跳过打包或打包失败） | 检查 `src/web-frontend/dist` 是否存在，重跑 `./deploy.sh` |
| 模型加载转圈/404 | `stream_url` 仍是内网 IP | 执行 §3.3 SQL 迁移 |
| 手机端模型打不开 | 同域反代未生效 / 未走相对路径 | 确认前端打包未设 `VITE_API_BASE_URL` |
| 后端 API 500 | 数据库未就绪 / 密码不符 | `./deploy.sh --logs` 看报错；核对 §3.1 密码 |
| 80 端口被占用 | 服务器已有 Nginx/Apache | 停掉占用服务，或修改 docker-compose 端口映射 |
| 上传大文件失败 | Nginx `client_max_body_size` 限制 | nginx.conf 已设 100M，如需更大请调大 |

---

## 八、部署检查清单（上线前逐项确认）

- [ ] 客户服务器已装 Docker + Compose
- [ ] 已修改 docker-compose.yml 所有默认密码
- [ ] 已执行 `stream_url` 内网 IP 迁移 SQL
- [ ] 前端打包未设置 `VITE_API_BASE_URL`（走相对路径）
- [ ] `./deploy.sh` 自检通过后，手机 + PC 各访问一次官网确认模型可加载
- [ ] （可选）已配置 HTTPS 证书
- [ ] 已做数据库 + 模型文件备份
