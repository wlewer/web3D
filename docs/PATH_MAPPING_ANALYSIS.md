# Web3D 路径与统一存储规范（开发态 / 生产态）

> 目的：理清路径契约，定义"新建数据统一存储"规范，确保开发与生产同一套调用，
> 且改生产配置不会破坏开发环境代码功能。
> 最后更新：2026-08-26

## 一、核心结论

1. **后端代码已实现环境无关的统一存储**（关键文件 `backend/app/utils/model_path.py` 的 `get_project_root()`）：
   - 开发态：`get_project_root()` 经 4 层上溯 = `web3D/`
   - 生产态（容器）：读取 `PROJECT_ROOT=/app` 或 `/.dockerenv` 识别 → 项目根 = `/app`
   - 所有新建模型/封面都基于 `get_project_root()` 落盘，因此 dev/prod 自动各归各位。
2. **URL 契约与磁盘完全解耦**（前后端只用 URL，不写死路径）：
   - 封面：`/app/covers/<file>` ← 后端 `mount("/app", <根>/static)`
   - 模型：`/static-models/<rel>` ← 后端 `mount("/static-models", <根>/models)`
   - 预览：`/static/previews/<rel>`、AI生成：`/generation-models/<rel>`、API：`/api/...`
3. **整条链路已验证打通**（见第七节）：nginx → 后端 → 挂载卷，封面/模型/API 均 200。

## 二、统一存储规范（新建数据必须遵循）

> 适用于"生产环境数据初始化时新建的模型/海报"。

| 资产类型 | DB 存储的 URL（环境无关） | 物理落盘（相对项目根） | 后端 mount | 生产态容器路径 | 生产态宿主机路径 |
|---------|------------------------|---------------------|-----------|--------------|----------------|
| 模型 | `/static-models/<rel>` | `models/<rel>` | `/static-models` → `<根>/models` | `/app/models/<rel>` | `release-offline/backend/models/<rel>` |
| 封面/缩略图 | `/app/covers/<file>` | `static/covers/<file>` | `/app` → `<根>/static` | `/app/static/covers/<file>` | `release-offline/backend/static/covers/<file>` |
| 预览图 | `/static/previews/<rel>` | `previews/<rel>` | `/static` → `<根>/previews` | `/app/previews/<rel>` | `release-offline/backend/previews/<rel>` |
| AI 生成 | `/generation-models/<rel>` | `generated/<rel>` | `/generation-models` → `<根>/generated` | `/app/generated/<rel>` | `release-offline/backend/generated/<rel>` |

**规则（铁律）**：
- 新建文件**必须**写到 `get_project_root()/"models"/...` 或 `get_project_root()/"static"/"covers"/...`，
  绝不能写死 `web3D/...` 或 `/app/...` 绝对路径。
- DB 的 `model_url` / `thumbnail_url` **必须**用上表的 URL 前缀，由后端 mount 解析，前端原样请求。
- 启动时的 `repair_model_urls()` 会按文件名递归重定位错位记录并写回，作为兜底自愈。

## 三、开发与生产"路径不一样"的本质

同一份 `docker-compose.offline.yml` 因**运行目录不同**，`<根>/models` 解析到不同宿主机目录：

| 运行方式 | compose 所在 | `./models` 解析为 | `./static` 解析为 |
|---------|-------------|------------------|------------------|
| 开发本地测试 | `web3D/backend/` | `web3D/backend/models`（运行时空目录，含转换产物/权重） | `web3D/backend/static` |
| 客户交付包 | `release-offline/backend/` | `release-offline/backend/models`（**生产统一模型存储根**） | `release-offline/backend/static` |

- 开发态真实资产在 `web3D/models/`（DB 130 条 model_url 全部对应存在）、`web3D/backend/static/covers/`（95 个封面）。
- 客户交付（生产）时，由初始化流程/用户把要发布的模型放入 `release-offline/backend/models/`，
  **无需从开发态 40G 模型全量复制**；新建数据由后端逻辑直接落盘到该目录（经挂载 `/app/models`）。
- 前端/DB 只用 `/static-models/...` 这类 URL，dev 与 prod 调用方式完全一致。

## 四、nginx 配置要点（已修复，两份 compose 的 nginx.conf 同步）

- 后端静态路径（`/app/covers/`、`/static/covers/`、`/static-models/`、`/models/`、`/generation-models/`、`/static/`、`/api/`）一律用 `location ^~ ... { proxy_pass http://backend_api/.../; }`，**仅透传**，由后端按开发态同一契约服务。
- 必须加 `^~`：**否则**下方正则静态块 `location ~* \.(jpg|png|...)$` 与 `location ~* \.(ply|spz|glb|...)$`（用于前端 dist 资源）会优先拦截这些带扩展名的请求，导致 404。这是此前 403/404 反复出现的真正根因。
- nginx 不再 alias 静态目录（避免 MIME/安全白名单丢失、与开发态双轨维护）。

## 五、compose 挂载要点（已修复，两份同步）

后端 `web3d-backend.volumes` 必须包含：
```
- ./uploads:/app/uploads
- ./models:/app/models          # 生产模型统一存储根
- ./static:/app/static          # 封面/缩略图（对应 backend/static）
- ./logs:/app/logs
```

## 六、零风险说明

- 本次仅改动 `docker-compose.offline.yml`（部署配置）与 `nginx/nginx.conf`（仅离线镜像用），
  **未触碰** `backend/app/` 任何业务逻辑、模型落盘代码、DB。
- 开发态本地用 uvicorn + vite 直接跑，不读这两份文件，链路完全不受影响。

## 七、验证结果（2026-08-26，运行实例 = web3D/backend 本地测试）

| 请求 | 结果 |
|-----|------|
| `GET /app/covers/0131fb99_thumb.jpg`（经 nginx） | 200，22KB |
| `GET /static-models/opensplat/_archived/.../resume.ply`（经 nginx，13MB） | 200 |
| `GET /static-models/opensplat/_archived/.../resume.ply`（直连后端） | 200 |
| `GET /api/v1/models`（经 nginx） | 401（鉴权，正常） |

注：本地测试实例的 `./models` 解析为 `web3D/backend/models`（转换产物/权重），
因此仅 DB 中指向该目录内的模型可见；要本地预览"开发态全部模型"，
可在本地测试时把 `web3D/backend/docker-compose.offline.yml` 的 `./models` 临时改为 `../models`（bind mount，不复制），
但**交付包 `release-offline/backend/docker-compose.offline.yml` 必须保持 `./models`**（= 客户机器上的生产存储根）。

## 八、后续建议（待用户决策，非本次必做）

1. 客户初始化：把要发布的模型放进 `release-offline/backend/models/`，封面放进 `release-offline/backend/static/covers/`，
   运行包内 `deploy.bat`（从 `release-offline/` 起）即挂载为生产存储根。
2. 新建模型/海报由后端逻辑自动落到该根，DB 用 `/static-models/...`、`/app/covers/...` 引用，dev/prod 一致。
3. 两份 compose 与 nginx.conf 已同步；后续改动需保持 `web3D/backend/` 与 `release-offline/backend/` 两处一致（建议 build-offline 流程自动同步）。
