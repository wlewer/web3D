# MEMORY — 跨会话长期事实（CodeBuddy 必读）

> 每次会话先读本文件 + 最新 daily log + 总纲 `docs/项目执行总纲/项目执行框架总纲-v2.1.md`。

## 跨 Agent 衔接 SOP
- 共享通道：`.codebuddy/memory/`（仓库级）。结束前在当天 `YYYY-MM-DD.md` 末尾追加「## 交接记录」；`git add .codebuddy/memory/ && git commit -m "docs(memory): 进度更新"`。

## 技术栈与目录
- React18+TS5+Vite5+AntD5+Zustand + 多引擎 3D + FastAPI/SQLAlchemy2.0 async；dev 用 SQLite，prod 用 PostgreSQL。
- 有效渲染引擎（showcase 仅 3 按钮）：`iframe`(SuperSplat/PlayCanvas 开源)、`spark`(npm,3DGS)、`threepipe`(npm,网格)。PlayCanvas 与 iframe 同底。
- 模型库 `web3D/models/`(开发态真实资产, 130+ 条全存在)；AI 权重 `backend/models/`。静态：`/app/**`→`backend/static/`；`/static-models/**`→`models/`。
- Node 转换服务 `services/splat-convert-service/`(端口 3001)；OpenSplat 唯一真源 `models/opensplat/`。
- Python `.venv312`（`.venv312\Scripts\python.exe`）。端口：前端 5173 / 后端 8000 / Node 3001。改后端须重启（无 --reload）。
- **开发态端口铁律（2026-08-28 血案）**：跑 dev(5173) 前必须确认 8000 是**原生后端**（`.venv312 uvicorn`，读源码 `web3D\backend\static` + `web3d.db`），而不是 `web3d-backend` Docker 容器（其卷指向 `release-offline\backend\`，与源码是两套资产）。二者同时存在时前端代理读到交付包副本 → 封面/模型大面积 404 + 导入异常。判据：交付包独有的资源 200、源码独有的 404 即为容器抢占。修复 `docker stop web3d-backend`；恢复交付环境 `cd release-offline && deploy.bat`。交付验证与开发态不可同时跑。

## 铁律
- 前端：`apiConfig.ts` 动态解析地址，禁硬编码 IP；改 `src/web-frontend` 后 `tsc -b` 零红线；npm 走根 `.npmrc` npmmirror。
- 后端：所有 fs 路径走 `app/utils/model_path.get_project_root()`（受 `PROJECT_ROOT` 环境变量覆盖），禁写死绝对路径。DB 只存环境无关 URL（模型 `/static-models/<rel>`、封面 `/app/covers/<file>`）。
- 用户偏好：蓝色调 `#3b82f6`；爱**实际跑通+截图验证**，不爱纯文档承诺；数字孪生底座禁自研渲染、复用开源。

## 空间标注内核（最高优先级攻坚）
- 按模型坐标层级(park→building→floor→device)+LOD 锚定标注。P0 已完成：`model_annotations` 表已建（data JSON 列 + 键列双轨）；端点 `GET/PUT/POST/DELETE /api/v1/models/{model_id}/annotations`（GET 公开、写需鉴权、replace 单事务 upsert+软删）；`get_model_viewer_settings` 表优先+blob 兜底。
- 难点：SplatMesh 无干净表面(楼面自由点选仅包围盒 fallback)；无 Scene Graph；splat 无深度缓冲；同物 GLB/SPZ 坐标不通用；iframe(SOG) 黑盒不可精确标注（须先解包流式 meta.json+webp 入 Base3DViewer）。
- 外景硬需求：模型须地理配准(上=+Y、北=-Z、比例=米、原点=锚点)，标注 xyz 才有东西南北/楼层义；Viewer 加指北 gizmo（必做）。
- 多模型合并预留：`ModelAnnotation.modelId?: string` + `AnnotationViewerHandle.getModelById?` 占位已留（S5+ 填实现）。

## OpenSplat 进度单一真源（DB 表）
- 权威 = `opensplat_tasks` 表；`.runtime.json` 仅热备、日志仅审计。`generation.py._pump` 每 1s upsert；终态写 error_detail/result_url/finished_at。口径 `int(step/total*100)`。

## 部署体系（离线闭环）
- 两套：① 打包镜像(推荐，`deploy.bat` 自动 `docker load`+`compose -f backend/docker-compose.offline.yml up -d`)；② 不打包源码(兜底, 需 VC++ 工具链)。`build-offline.bat`→`release-offline\`（含 6 基础镜像 tar）。
- `web3d-convert` 容器(3001，NODE_SERVICE_URL=`http://web3d-convert:3001`)；与后端共享 `./uploads`/`./models` 卷。nginx `nginx:1.25-alpine`。
- **后端离线镜像铁律**：opensplat 底座 `web3d-opensplat:cpu`=Ubuntu22.04/glibc2.35/python3.10。①`ENTRYPOINT`须覆盖底座自带 opensplat 为 `["/opt/venv/bin/uvicorn"]`；②后端跑 3.10 venv(不追 3.12)；③`PROJECT_ROOT=/app`(get_project_root 容器里少一级 backend 会算成 `/`→`/models` 未挂载)；④以 root 运行(去 `USER appuser`，Windows Docker 挂载 UID 不稳会 PermissionError)。
- **交付粒度**：`build-backend-only.bat` 重建 `release-offline/backend/images/web3d-backend.offline.tar`，客户重跑 `deploy.bat` 自动 load。
- **deploy.bat 运行位置（铁律）**：`deploy.bat` 由 `build-backend-only.bat` 复制到 `release-offline\` 顶层（非 `release-offline/backend/`、非项目根）。其 `set BACKEND_DIR=%~dp0backend` 依赖 `%~dp0`=release-offline\，故**必须从 `release-offline\` 顶层运行**；从 `release-offline\backend\` 或项目根运行会因路径算错而报 `image dir not found`。调试 bat 用 `cmd` 手动跑+全选复制输出，勿双击（双击可能跑旧副本/快捷方式指向旧位置）。
- **batch `if exist` 目录坑（已修）**：`if exist "%DIR%"` 对**无尾随 `\`的目录**会按文件判断→目录误判缺失；检查目录必须 `"%DIR%\"` 或 `"%DIR%\*"`。`deploy.bat` 的 images 目录检查已改为 `if not exist "images\" if not exist "%IMAGES_DIR%\"`（先查 cd 后相对 `images\` 兜底，避开绝对路径带 `\` 的 `if not exist` 假阳性）。
- **交付 deploy.bat 必须重发（防客户旧副本）**：deploy.bat 改过判断逻辑后须用 `build-backend-only.bat` 重新生成 `release-offline` 包并重发客户；客户机器上的旧副本会卡在 `image dir not found`→`pause`（其文件若只含 `PROJECT_ROOT/BACKEND_DIR/IMAGES_DIR` 三行 debug、无 `EXIST_TEST`/`falling back` 即旧副本）。客户卡 pause 时先核对其 `release-offline\deploy.bat` 是否含最新判断 `if not exist "images\" if not exist "%IMAGES_DIR%\"`。
- **nginx 静态坑**：所有后端前缀 location(`/app/covers/`、`/static/covers/`、`/static-models/`、`/models/`、`/generation-models/`、`/static/`、`/api/`)加 `^~` 优先于正则，否则正则抢静态资源→404。改完 `docker compose restart web3d-nginx`。
- **双副本同步**：`web3D/backend/` 与 `release-offline/backend/` 的 compose+nginx 是两份独立文件，改一处同步另一处。
- 生产模型根 = `release-offline/backend/models/`；不要全量复制 40G，交付时放要发布的。

## 标注 API 实战要点
- `POST /api/v1/models/` 必须带结尾斜杠；`DELETE .../annotations/{aid}` 返回 200（非 204）；`PUT .../annotations` 整体替换（破坏性，测试自建隔离模型）。e2e 脚本 `tests/annotation_e2e.py`(urllib 零依赖)。dev admin：`admin@web3d.com`/`Admin123456`。

## supersplat-viewer26 二开
- 物理拆解：`index.js`→`mods/` 13 文件(由 `index.html` 经典 `<script>` 顺序加载)。权威原始源 `backend/static/supersplat-viewer26/index - 副本.js`；旧单文件 `index.bundle-legacy.js` 回滚。改动落 `mods/m05/m10/m12`；已知缺陷 M12 `parseHexColor` 未定义(落 m12-entry.js)。克隆 `_clones/viewer26-beta-*/` 受管，勿改上游。

## 客户部署闭环分析（2026-08-27 本地 docker 实跑验证**通过**）
- seed `release-offline/backend/seed/web3d.db`：models_3d=34、schema_dict=34、convert_tasks=21。AUTO_MIGRATE_SEED 同步链路通（已加 exclude 任务/日志表，需重建 backend 镜像生效）。
- **2026-08-27 本地 docker 实跑**：nginx:80 / backend:8000 / convert:3001 全 200；PG 已同步 34 模型（total=34）；70 资源 URL 全 200（封面30/模型32/流式6），**0 缺失**。
- 补全 4 个漏打包资源（从 `web3D/models/` 同步进 `release-offline/backend/models/`）：`民宿.sog`、`ztx/千岛湖.sog`、`supersplat/da96b300/`、`supersplat/05f8e1af/`。`check_seed_assets.py` 修复 URL 编码+static 卷后输出 [PASS]。
- 教训：check_seed 初版误报 70 缺失（只查 models 卷漏掉 static 卷封面、未 unquote DB 中 URL 编码串、bind mount 新增文件延迟三重叠加），真实交付包完整。
- Windows Docker Desktop bind mount 对新增大文件有数秒同步延迟，验证时 curl 需稍等。

## img2threejs（图像转 3D 代码）架构铁律
- **本质**：LLM Agent 工作流 + 纯 Python 标准库(CPU)确定性脚本。不是 3D 神经网络/扩散模型。
- **需大模型**：是，需**视觉大模型**（多模态 LLM，如 qwen-vl-max / gpt-4o / Claude），它是「大脑」看图理解结构并写 Three.js 代码。纯文本模型(deepseek-chat/qwen-plus)不支持看图，不可用。
- **需 GPU**：本地**不需要**。forge 脚本纯 stdlib 跑 CPU；大模型推理在云服务端(阿里云/OpenAI GPU)。仅可选 SAM2/Depth Anything/MediaPipe 证据层用本地 GPU，且不参与主流程、不审批 pass，可忽略。
- **CPU 可以**：整个核心闭环 CPU 跑通。
- **集成落点**：`backend/app/services/img2threejs_service.py`（视觉LLM+探针+降级）、`llm_client.chat_with_image`（多模态）、`api/v1/img2threejs.py`（任务轮询）、前端 `buildGeneratedGroup` 沙箱执行真实返回代码。
- 配置：`AI_IMG2THREEJS_MODEL`(默认 qwen-vl-max)/`AI_IMG2THREEJS_PROVIDER`(默认 aliyun)。注意阿里云**免费额度耗尽会 403**，需开通付费或换有额度视觉 key 才出真实图衍生代码；未配置则优雅降级模板。
