# MEMORY — 跨会话长期事实（CodeBuddy 必读）

> 本文件由 CodeBuddy 维护，存放跨多日、有持久价值的事实/约定/偏好。
> 每次会话开始前，CodeBuddy 应读取本文件 + 最新 daily log（`YYYY-MM-DD.md`）。

---

## 跨 Agent 衔接 SOP
- **共享通道**：`.codebuddy/memory/`（项目仓库级，跟 Git 走，跨账号可用）。IDE 记忆面板是账号本地，换账号丢失，不可作为共享通道
- **结束工作前**：在当天 `YYYY-MM-DD.md` 末尾追加「## 交接记录」
- **接手第一步**：`git pull` → 读 `MEMORY.md` → 读最新 daily log → 读总纲 `docs/项目执行总纲/项目执行框架总纲-v2.1.md`
- **commit**：`git add .codebuddy/memory/ && git commit -m "docs(memory): YYYY-MM-DD 进度更新"`

---

## 🔴 项目核心技术认知底座（2026-08-12，开发前必读）
- **核心认知文档**：`docs/04-开发文档/Web3D核心技术认知地图-v1.0.md`（实际技术栈 + 6 引擎体系 + 模型管线 + AI生成 + OpenSplat 续训 + 流式加载）
- **实际技术栈**（非文档旧描述）：React18+TS5+Vite5+AntD5+Zustand + 多引擎3D(Spark/MKelloGG/Threepipe/Aholo/iframe/Playcanvas) + FastAPI/SQLAlchemy2.0 async + SQLite(dev) + 多厂商AI生成(混元/通义/TRELLIS/Gamba)
- **Node 转换服务**：`services/splat-convert-service/`（原名 backend-node 已改名，端口 3001，PLY→SPZ/SOG/GLB/LOD）
- **3D 渲染引擎**：`EngineManager.ts` 状态机 + 回退链 + WebGPU 4级检测 + resolveViewer 绑定引擎
- **模型管线**：`model_pipeline/pipeline.py` 四阶段（analyze→LOD→压缩→缩略图）
- **3D 生成**：`services/generation/` 多厂商（混元/通义/TRELLIS.2/Gamba/TripoSR）
- **OpenSplat**：`models/opensplat/`，续训需完整 COLMAP + 合格 PLY

## 项目关键约定（速查）
- **根目录规范**：只允许 README 系列、CHANGELOG、CONTRIBUTING、FAQ、LICENSE、go.mod/package.json/.gitignore（详见 `docs/04-开发文档/根目录规范总结-v1.1.md`）；临时验证脚本放 `tests/` 用完删
- **端口**：前端 5173（Vite dev），后端 8000（FastAPI），重启后端 `cmd //c "taskkill /F /PID <pid>"`
- **Python 环境**：虚拟环境 `.venv312`（项目根）；所有启动脚本用 `.venv312\Scripts\python.exe` 绝对路径
- **vendors/**：纯源码学习目录，禁止 npm install/build
- **镜像源**：所有下载必须用国内镜像（`.codebuddy/rules/china-mirrors.mdc`）；uv/pip 已配清华 PyPI（用户级 `UV_INDEX_URL`/`PIP_INDEX_URL`）

---

## 🔴 资源目录唯一真源（2026-08-10，见 docs/04-开发文档/资源路径规范-v1.0.md）
- ✅ 模型终态库唯一真源 = `web3D/models/`（`models/opensplat/` 产物、`models/generated/`、`models/converted/`、`models/supersplat/`）
- ❌ `backend/models/opensplat/` **已废弃**（残留归档 `_archived/`，无有效 PLY，新代码禁止写入）
- ✅ `backend/models/segment-anything-2/` **真实被调用**（SAM2 权重，AI 推理依赖，不可删/移）；`backend/models/` 只放 AI 推理权重
- ❌ `backend/uploads/` 只放临时上传/中间产物，非终态库；映射 `/generation-models/` → `backend/uploads/generation/`
- ✅ `config.py` 顶部已落地 `_PROJECT_ROOT = Path(__file__).resolve().parents[2]`（config.py 在 `app/` 下），派生 `MODELS_DIR/OPENSLAT_DIR/CONVERTED_DIR/SUPERSPLAT_DIR/GENERATED_DIR/UPLOAD_DIR/LOGS_DIR`；`api/v1/*.py` 因多两层需 `parents[4]`，等价运行正常，新代码一律用 `settings.MODELS_DIR` 等

## 🔴 静态挂载路径映射表（查文件前必看）
`backend/app/main.py` line 260-318，`__file__` 上溯 3 层到项目根 `web3D/`。
| URL 前缀 | 真实磁盘目录 |
|:---|:---|
| `/static-models/**` | `d:\HBuilderProjects\web3D\models\`（项目根，非 backend/） |
| `/supersplat-models/**` | `web3D\models\supersplat\` |
| `/app/**` | `web3D\backend\static\` |
| `/generation-models/**` | `web3D\backend\uploads\generation\` |

⚠️ `backend/models/opensplat/` 是错误目录；真实产物在 `models/opensplat/`（项目根）。
⚠️ `/static-models` 扩展名白名单（放行 .ply/.splat/.spz/.glb，`.json/.jpg/.webp` 一律 404）→ meta.json 必须走专用 API。
⚠️ `previews/`（根）= `/static/previews/` 真源（Showcase/SuperSplatGallery/AnnotationLayer 引用），保留。

## 🔴 两个 opensplat 目录
- `web3D/models/opensplat/` = 唯一真源（被 generation.py/experimental.py/静态 `/static-models/opensplat/` 调用）
- `backend/models/opensplat/` = 仅废弃残留（归档 `_archived/`），不合并

---

## 🔴 地址/IP 动态化规范（v2.39 审查落地，2026-08-10）
- 前端 `apiConfig.ts`：`buildApiUrl`/`getModelBase` 动态解析（localStorage > env > 同域代理）；`applyServerEndpoint()` 启动拉 `/api/v1/settings/service-endpoints/public` 动态应用
- 后端内部地址（`TRELLIS2_DOCKER_URL`/`NODE_SERVICE_URL`/`MINIO_ENDPOINT` 等）均为 pydantic 字段，localhost 仅默认值，生产用 env 覆盖
- CORS：`CORS_ORIGINS` + `CORS_EXTRA_ORIGINS`(env 追加)；`FRONTEND_URL`(config.py) 取代写死
- **禁止**：前端 fetch 直接拼 `http://IP`（必须 `buildApiUrl`/`getModelBase`）；错误提示含具体 IP
- 审计工具：`tests/scan_hardcoded_urls.py` + `scan_hardcoded_urls_backend.py`

## 🔴 API 地址解析规范（2026-08-09）
- 业务接口一律 `buildApiUrl('/api/v1/xxx')`（base 空时相对路径，走 Vite proxy / Nginx）；**禁止** `fetch(\`${getApiBase()}/api/v1/xxx\`)` 写死
- 大文件(.webp)用 `getModelBase()` 直连 :8000
- `172.18.144.1:8000` 事故：清 `localStorage.removeItem('web3d_api_base')`
- **排障铁律**：CORS + 500 同时出现 = 后端 500，先查后端

---

## 🔴 测试数据/脚本归一口径（2026-08-10 用户强约束）
- 根目录红线：禁止 `web3D/` 或 `backend/` 根写 `.db`/`nul`/`$null`/`*_test.db`/`run_*_smoke.bat`/`_*.mjs`/`_*.py`/`*.log`
- 测试脚本 → `tests/`；测试数据 → `tests/data/`；运行 DB → `backend/database/`；运行日志 → `backend/logs/`

## 🔴 日志单一真源
- 唯一真源 = `backend/logs/`（uvicorn.log / node-service.log）；OpenSplat 训练 → `models/opensplat/_logs/{uid}.log`
- `config.py` `LOGS_DIR` 已建；禁止写 `backend\uvicorn.log`（根）或 `services\splat-convert-service\service.log`
- `backend/tests/`（pytest）与 `scripts/`（运维）不同源，不合并

## 🔴 Node 转换服务已改名 `services/splat-convert-service/`（2026-08-12 认知修正）
- **目录**：`services/splat-convert-service/`（**原名 `backend-node/` 已改名删除**，代码/配置/启动 bat 均已用新名，勿再引用旧名）
- **入口**：`node services/splat-convert-service/src/index.js`（端口 **3001**，`NODE_SERVICE_URL`）
- **功能**：3D 高斯 Splat 转换（PLY→SPZ/SOG/GLB/LOD/MetaJson），用 `@playcanvas/splat-transform` GPU 加速
- **调用链**：前端 ModelConvertPage → `/api/v1/settings/model-convert/*` → `model_convert.py` → HTTP `localhost:3001`；Node 服务未启动时**自动回退 CLI**（splat-transform），不会整体报错
- **前端不直接调 3001**，全部经 Python 后端中转
- `service.log` 违反日志规范（应在 `backend/logs/`），待清理
- 去 Node 化方案（待用户拍板）：先验证全局 `splat-transform` CLI 可用 → 启动脚本移除 Node 服务启动 + splat_client.py 改纯 CLI → 再安全迁 oldFile

## 🔴 前端依赖 Monorepo 设计方案（v1.1 定稿，2026-08-11）✅ 已成功落地
> 方案文档：`docs/04-开发文档/前端依赖Monorepo设计方案-v1.0.md`（v1.1）
> 状态：**已实施完成并验证通过**（npm workspaces 转换成功，dev+build 正常）
> 🔴 **关键落地结论（防重蹈）**：
> - 转换成功关键 = 把 `vite.config.ts` + `vitest.config.ts` 的 `resolve.alias` 从 `node_modules/three` 改为 `../../node_modules/three`（依赖 hoist 到根后 alias 必须指向根）
> - 之前误判"npm 不建 symlink 导致失败"→ 真根因是 vite alias 写死本地路径
> - 验证：dev HTTP 200 + `vite build` 1.98s 0 error；根 node_modules=523 项，web-frontend 仅 3 项独有
> - 无需 pnpm！npm workspaces 已正常工作

### 现状（36 个 package.json，4 类）
- A 根脚本工程：sharp/canvas（供 `scripts/`）；B 前端主应用 `src/web-frontend`（React+TS+Vite+AntD+Spark，45 依赖，核心）；C 移动端 `capacitor-app`(Capacitor8) / `miniprogram`(微信 three)；D 第三方克隆 `src/editor`/`src/supersplat`/`src/supersplat-viewer`/`src/splat-transform`（PlayCanvas 官方克隆）

### 已验证关键事实
- **web-frontend 0 处本地引用 D 类**（全走 node_modules 远程 @playcanvas/*）→ D 类是源码副本，不参与主应用构建
- **版本互斥**：D 类 node>=22.22/playcanvas2.21.3；B 类 playcanvas2.18.0/Vite8 → 不可全合并
- **miniprogram 特殊**：微信"构建 npm"，hoist 不兼容，不进 workspace

### 定稿决策（实施时遵守）
1. **包管理器**：本期 npm workspace（低风险）；pnpm 国内更优但列为升级路径（阶段4：`pnpm import` 平滑升级）
2. **workspace 成员** = `src/web-frontend` + `capacitor-app`；**miniprogram 不进**（微信约束）
3. **D 类 + vendors/**：独立、禁止 npm install、.gitignore 其 node_modules
4. **根 .npmrc**：`registry=https://registry.npmmirror.com` + `legacy-peer-deps=true`
5. **根 package.json**：加 `"private":true` + `"workspaces":["src/web-frontend","capacitor-app"]`

### 🔴 为什么这样设计（防下一个 Agent 误解）
- **不要**把 D 类（src/editor 等）并入根 workspace——它们是 PlayCanvas 上游克隆，合并会依赖地狱+污染上游同步
- **不要**动 services/splat-convert-service/（有用 Node 转换服务，见上节）
- **不要**把 miniprogram 收进 workspace（微信构建 npm 不认 hoist）
- workspace 只解决"自研前端群依赖单源"，不解决"第三方克隆存在"问题

## 🔴 无用目录已迁 oldFile（2026-08-10，待用户手动删）
- `backend-node-bak/`（旧 Node 服务备份副本，非活动）、`uploads/`（根空壳）、`artifacts/`（根，已并入 `tests/artifacts/`）

---

## 🔴 OpenSplat 续训门槛（v2.31 C++ 实证 + v2.32 阶段固化，2026-08-10）
opensplat.cpp 执行顺序：`:114 inputDataFromX`(COLMAP 先加载，残缺 throw) → `:125 Model` → `:139 step=loadPly(resume)+1`(最后才读 PLY)
⇒ 「有 PLY」≠ 能续训，COLMAP 残缺时 PLY 没机会读。
| 模式 | 硬条件 | 起始 step |
|:---|:---|:---|
| Checkpoint-Resume（真续训） | 合格 PLY **AND** 完整 COLMAP | N+1 |
| COLMAP-Resume（复用 SfM） | 完整 COLMAP | 1 |
- 完整 COLMAP = `database.db>1MB` + `sparse/0/{cameras,images,points3D}.bin` 三件套 + `images/` 非空
- 合格 PLY = 行1 `ply` / 行2 `format binary_little_endian 1.0` / 行3 `comment Generated by opensplat at iteration N` 且 N>=1
- 续训 `-n` 必须给累计总步数（小了 lr 钳 lrFinal 空转；`stopSplitAt=maxSteps/2` 小了不分裂新高斯）
- v2.32 阶段固化：`train_pipeline.py` `_write_stage_marker` → `models/opensplat/_stage_{uid}.json`（sfm/sparse/ckpt/done）；`resume-resources` 优先读索引（仍校验 `points3D.bin` 真实存在）
- 实测 16 个 work 目录仅 3 个可续训（1ca090cd/29a48ea8 真续训、e4f2440c 仅 COLMAP），13 个 mapper 集体失败
- 铁律：`experimental.py` 用 `parents[4]`；glob `opensplat_{task_uid}_*.ply`（纯 uid 无前缀）；B 类 sidecar `meta.json` 非续训门槛

## 🔴 两种 meta.json 别混淆
- **A. 流式渲染 meta.json（SOG）**：`models/converted/`、`models/supersplat/`，可从任意 PLY 随时重生成
- **B. OpenSplat 精修 sidecar**：`<uid>.ply.meta.json`，仅 `train_pipeline.py` 训练成功后才写；A 可从 PLY 生成，B 不能反推

## 🔴 OpenSplat 任务标识 / API 契约（v2.61 审计落地，2026-08-10，见 docs/04-开发文档/OpenSplat任务标识命名规范-v1.0.md v1.1）
- **UID 前缀**：store key / 磁盘文件 / 初训轮询键 = `opensplat_{hex8}`；精修 = `refine_{source_uid}`；`resume-resources` 返回 `uid`(纯 hex) 与 `task_uid`(**带前缀**)
- **URL 前缀铁律**：`buildApiUrl(path)` 不补前缀，所有 `/experimental/...` 必须显式写 `/api/v1/experimental/...`（漏写 → 404）
- **续训选择器键铁律**：前端续训入口一律传 `item.task_uid`（带前缀），禁止 `item.uid`（纯 uid）
- **v2.61 已修 3 bug**：① 续训卡片 `resumeTraining(item.uid)`→`item.task_uid`；② 早停 URL 补 `/api/v1`；③ 取消 URL 补 `/api/v1`（用户"取消未成功"真正根因）

---

## 偏好与历史决策
- 用户偏好 **蓝色调**（BSERP 官网紫→蓝 `#3b82f6`）
- 用户偏好 **「实际能跑通 + 截图验证」** 而非纯文档承诺
- 阶段划分：v2.1 总纲 6 阶段（基础框架/可视化设计器/AI智能/应用运行时/平台完善/测试上线）

---

## ⚠️ 代码编辑铁律（用户强烈要求，避免返工）
1. `replace_in_file` 删除/重构后**立即 `read_lints`** 查标签/括号配对
2. **交付前必须实际验证**：前端启 dev server 查无 PARSE_ERROR；后端 `py_compile`/`ast.parse` 验语法，运行期逻辑改完重启后端
3. 绝不把语法/编译验证甩给用户；验证真实跑通（exit 0 / 日志 ready）再回复"完成"
4. antd 废弃 API：`addonBefore/After` 传 `<span>`；`Slider tipFormatter`→`tooltip={{formatter}}`；`Modal destroyOnClose`→`destroyOnHidden`
5. **🔴 fetch + AbortController 重试三件套**（2026-08-12 OpenSplatModels/Logs bug 教训）：
   - 递归重试只在 `attempt === 0` 时 `abort()` 上一轮（否则每次重试自我取消，永远失败）
   - catch 块识别 `AbortError` / `ctrl.signal.aborted` **直接 throw 不重试**
   - 主 `useEffect` 必须 `return () => abortRef.current?.abort()`（否则组件卸载后请求链还在跑）

---

## 🔴 近期工作交接（2026-08-11 ~ 08-12，接手必读）

### A. OpenSplat 生成页「后台菜单绑定引擎」打通（已完成，已提交 dev commit 1fc8e028）
**目标**：证明 `/admin/opensplat/generation` 预览区真正用后台菜单（nav_menus）绑定的渲染引擎，而非内置兜底。
**关键修复**：
- `src/web-frontend/src/core/template/resolveViewer.ts`：统一引擎解析层（优先级：URL ?engine= > 菜单 config.render_engine > 模板 > 全局 > 内置兜底）；`loadEngines()` 读 `/api/v1/render-engines`（返回 `{success,total,data}`），记录带 `display_name`（可读名，如 "Viewer26"）、`engine_kind`、`viewer_path`。
- `OpenSplatPage.tsx`：**曾因 `useMemo` 同步调用 async `resolveViewer` 导致 resolvedEngine 是 Promise、绑定失效** → 改为 `useEffect + await` 存 `resolvedEngine` state。这是核心 bug 修复点，下一个 Agent 动这块时勿退回同步写法。
- 引擎可读名：Tag/品牌优先用 `display_name`（如 Viewer26），fallback `engine_key@version`。

### B. viewer26 品牌/布局优化（已完成）
文件：`backend/static/supersplat-viewer26/index.html` + `index.css`
- **根因**：`#viewerBranding` 默认 `hidden`，原 JS 仅 `viewUrl` 存在时才显示 → 嵌入 iframe 场景品牌区一直隐藏，所以 `?brand=` 文字覆盖看不到。
- 改动：① 火焰 `<svg>` → `<img id="viewerBrandingLogo" src="./logo.png">`；② brand 覆盖块强制 `classList.remove('hidden')` 并显示 logo + `?brand=` 文字；③ logo 复制到 `backend/static/supersplat-viewer26/logo.png`（源 `docs/mobile-ui-designs/logo.png`）；④ CSS `#viewerBranding > img` height:24px；⑤ `#annotationNav { display:none !important }` 隐藏顶部三个按钮；⑥ `OpenSplatPage.tsx` `.os-preview-wrap` 改为 `width:100%; height:640px`（原 520）；`.os-grid` 列宽 `1fr 1.18fr` → `1fr 1.7fr`；⑦ 删除了预览区上方三个引擎 Tag（引擎/来源/PlaycanvasViewer）。
- **验证**：curl `logo.png`=200；index.html 含 `viewerBrandingLogo`；tsc 0 错误。

### C. 数据库真相（务必记住）
- 开发用 SQLite，唯一活跃库 = **`backend/web3d.db`**（`config.py`: `sqlite+aiosqlite:///{BACKEND_DIR/web3d.db}`）。
- `backend/database/*.db`（web3d_test*/smartai.db/旧 web3d.db）全是废弃副本，别碰。
- PostgreSQL 是生产备选（config.py 注释），开发不需要。

### D. 备份（已完成，在 `backups/`）
三包 + 恢复指南：
- `backup-frontend-20260812_001500.tar.gz`（223M）= src/web-frontend 代码
- `backup-backend-20260812_001500.tar.gz`（130M）= backend 代码 + **真实库 backend/web3d.db**
- `backup-root-config-20260812_001500.tar.gz`（66K）= 根启动配置（.env/.npmrc/启动脚本/package.json/package-lock.json）
- `backups/恢复指南.md` = 完整恢复步骤
**排除**：uploads(3.4G)/models(1.2G)/logs/venv/__pycache__/测试库 db（数据类可重建）。
**恢复铁律**：前端必须从**根目录** `npm install`（npm workspaces，lockfile 在根，禁 cd src/web-frontend 单独装）；强制走 `.npmrc` npmmirror。

### E. 待下一个 Agent 可能的延续点
- viewer26 品牌/布局已按用户要求落地，但用户仍未最终视觉确认（建议硬刷新 Ctrl+Shift+R 验证 logo+Viewer26 显示）。
- 若要做「预览区完全贴边无卡片内边距」需把预览卡移出 `.os-grid` 改整行（用户提过但未要求做）。
- 已提交 dev（commit 1fc8e028），未 push 远程（用户未要求 push）。

---

## 🔴 CodeBuddy 设置面板配置现状（2026-08-12）

**项目级 `.codebuddy/`（进 Git，跟项目走）**：
- rules/：china-mirrors、code-modularity（已精简 5.7KB）、root-cleanliness ✅
- agents/：web3d-backend-dev、web3d-frontend-dev、web3d-3d-pipeline-expert、**web3d-quality-reviewer**（质量关卡）✅
- skills/：web3d-3d-models、web3d-fastapi-arch、web3d-frontend-react、**web3d-code-quality**、**web3d-testing**、**web3d-tech-radar** ✅

**用户级 `C:\Users\boston\.codebuddy/`（跟账号走，不进 Git）**：
- mcp.json：含 filesystem/github/sqlite/fetch/git（**github PAT 是占位符待填**，MCP 因含密钥必须留用户级，勿放项目级）
- skills/：6 个通用方法论（api-and-interface-design、code-simplification、context-engineering、data-analysis、frontend-design-ui-ux、spec-driven-development）
- agents/：测试工程师、Agent_one
- settings.json：10 个插件已启用（pptx/pdf/docx/xlsx/agent-browser/playwright-cli/skills-sec-audit/atuin 等）
- **connectors/ 空**：CloudBase/EdgeOne Pages 集成未连接（需用户 OAuth 授权）

**镜像**：uv/pip 已配清华 PyPI（用户级 `UV_INDEX_URL`/`PIP_INDEX_URL`）；npm 走 npmmirror（根 .npmrc）
