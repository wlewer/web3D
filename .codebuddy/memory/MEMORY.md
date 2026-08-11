# MEMORY — 跨会话长期事实（CodeBuddy 必读）

> 本文件由 CodeBuddy 维护，存放跨多日、有持久价值的事实/约定/偏好。
> 每次会话开始前，CodeBuddy 应读取本文件 + 最新 daily log（`YYYY-MM-DD.md`）。

---

## 跨 Agent 衔接 SOP
- **共享通道**：`.codebuddy/memory/`（项目仓库级，跟 Git 走，跨账号可用）。IDE 记忆面板是账号本地，换账号丢失，**不可**作为共享通道
- **结束工作前**：在当天 `YYYY-MM-DD.md` 末尾追加「## 交接记录」
- **接手第一步**：`git pull` → 读 `MEMORY.md` → 读最新 daily log → 读总纲 `docs/项目执行总纲/项目执行框架总纲-v2.1.md`
- **commit**：`git add .codebuddy/memory/ && git commit -m "docs(memory): YYYY-MM-DD 进度更新"`

---

## 项目关键约定（速查）
- **根目录规范**：只允许 README 系列、CHANGELOG、CONTRIBUTING、FAQ、LICENSE、go.mod/package.json/.gitignore（详见 `docs/04-开发文档/根目录规范总结-v1.1.md`）；临时验证脚本放 `tests/` 用完删
- **端口**：前端 5173（Vite dev），后端 8000（FastAPI），重启后端 `cmd //c "taskkill /F /PID <pid>"`
- **Python 环境**：虚拟环境 `.venv312`（项目根）；所有启动脚本用 `.venv312\Scripts\python.exe` 绝对路径
- **vendors/**：纯源码学习目录，禁止 npm install/build
- **镜像源**：所有下载必须用国内镜像（`.codebuddy/rules/china-mirrors.mdc`）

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
- `config.py` `LOGS_DIR` 已建；禁止写 `backend\uvicorn.log`（根）或 `backend-node\service.log`
- `backend/tests/`（pytest）与 `scripts/`（运维）不同源，不合并

## 🔴 backend-node 是「有用」的 Node 转换服务（2026-08-11 修正：非待删）
- 独立 Express 微服务，端口 **3001**，做 PLY→SPZ/SOG/GLB/LOD/MetaJson 转换
- Python 后端 `splat_client.py` 优先 HTTP 调 `http://localhost:3001`（`NODE_SERVICE_URL`，config.py:262）；`model_convert.py` 失败回退 CLI `splat-transform`
- `启动本地开发.bat:160-171` 标准启动流程依赖它；**不可贸然删除/迁移**（删则启动报错 + 失常驻服务优化）。仅其 `service.log` 违反日志规范，应清理
- 去 Node 化方案（待用户拍板）：先验证全局 `splat-transform` CLI 可用 → 启动脚本移除 backend-node 启动 + splat_client.py 改纯 CLI → 再安全迁 oldFile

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
- **镜像现状**：项目已用 npmmirror（build-offline.bat:31 + lockfile resolved 均 npmmirror）；根 `.npmrc` 尚不存在需新增；`.codebuddy/rules/` **无 china-mirrors.mdc**（旧记录过时，需新建）

### 定稿决策（实施时遵守）
1. **包管理器**：本期 npm workspace（低风险）；pnpm 国内更优但列为升级路径（阶段4：`pnpm import` 平滑升级）
2. **workspace 成员** = `src/web-frontend` + `capacitor-app`；**miniprogram 不进**（微信约束）
3. **D 类 + vendors/**：独立、禁止 npm install、.gitignore 其 node_modules
4. **根 .npmrc**：`registry=https://registry.npmmirror.com` + `legacy-peer-deps=true`
5. **根 package.json**：加 `"private":true` + `"workspaces":["src/web-frontend","capacitor-app"]`

### 实施步骤（方案第七节，4 阶段可回滚）
- 阶段1：改根 package.json + 新增根 .npmrc + .gitignore 增补 D 类 node_modules + 新建 china-mirrors.mdc 规则
- 阶段2：根 `npm install`（hoist）→ 验证 `npm run dev -w src/web-frontend` + capacitor-app
- 阶段3：删 `src/web-frontend/node_modules`（由根 hoist 替代）+ docs 记录约定
- 阶段4（可选，pnpm 升级）：`pnpm import` + pnpm-workspace.yaml
- **回滚**：git checkout + 删根 node_modules + 子包重 npm install；**不修改任何源码**

### 🔴 为什么这样设计（防下一个 Agent 误解）
- **不要**把 D 类（src/editor 等）并入根 workspace——它们是 PlayCanvas 上游克隆，合并会依赖地狱+污染上游同步
- **不要**动 backend-node（有用 Node 转换服务，见上节）
- **不要**把 miniprogram 收进 workspace（微信构建 npm 不认 hoist）
- workspace 只解决"自研前端群依赖单源"，不解决"第三方克隆存在"问题

### 待办（下一个 Agent）
- [ ] 等用户说"开始实施"后，按方案第七节阶段1-3 执行
- [ ] 新建 `.codebuddy/rules/china-mirrors.mdc`（npmmirror 铁律，当前缺失）
- [ ] 可顺手清理 `src/web-frontend/` 下的违规文件（`nul`、`web3d_test.db`、`ts-errors.txt` 等，违反根目录规范）

## 🔴 无用目录已迁 oldFile（2026-08-10，待用户手动删）
- `backend-node-bak/`（backend-node 备份副本，非活动）、`uploads/`（根空壳）、`artifacts/`（根，已并入 `tests/artifacts/`）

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

---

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
