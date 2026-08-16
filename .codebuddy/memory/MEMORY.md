# MEMORY — 跨会话长期事实（CodeBuddy 必读）

> 存放跨多日、有持久价值的事实/约定/偏好。每次会话先读本文件 + 最新 daily log + 总纲 `docs/项目执行总纲/项目执行框架总纲-v2.1.md`。

---

## 跨 Agent 衔接 SOP
- **共享通道**：`.codebuddy/memory/`（项目仓库级，跨账号可用）。
- **结束工作前**：在当天 `YYYY-MM-DD.md` 末尾追加「## 交接记录」；`git add .codebuddy/memory/ && git commit -m "docs(memory): 进度更新"`。

## 核心技术栈
- React18+TS5+Vite5+AntD5+Zustand + 多引擎 3D + FastAPI/SQLAlchemy2.0 async + SQLite(dev) + 多厂商 AI 生成。
- **有效渲染引擎（ showcase 页仅保留 3 个按钮 ）**：`iframe`（SuperSplat/PlayCanvas 底座，源码级开源）、`spark`（npm 包，3DGS）、`threepipe`（npm 包，传统网格）。`PlayCanvas` 与 `iframe` 同底；`MKelloGG` 为空壳，已下架。
- **Node 转换服务**：`services/splat-convert-service/`（端口 3001，PLY→SPZ/SOG/GLB/LOD）。
- **引擎解析唯一真源**：`src/core/template/resolveViewer.ts`；`loadEngines()` 读 `/api/v1/render-engines`（返回 `{success,total,data}`）。
- **OpenSplat**：唯一真源 `models/opensplat/`；续训需完整 COLMAP + 合格 PLY。

## 关键目录与挂载
- 模型库 = `web3D/models/`；AI 权重 = `backend/models/`（SAM2 在 `backend/models/segment-anything-2/`）。
- 静态挂载：`/app/**` → `web3D/backend/static/`；`/static-models/**` → `web3D/models/`。
- 开发数据库唯一真源：`backend/web3d.db`。
- 运行日志 → `backend/logs/`；测试脚本 → `tests/`。

## 前端铁律
- `apiConfig.ts` 动态解析地址；禁止硬编码 `http://IP`。
- 改动 `src/web-frontend` 后跑 `tsc -b` 零红线。
- npm 工作区：根目录 `npm install`，禁子目录单独安装，走根 `.npmrc` npmmirror。

## 后端铁律
- Python 环境 `.venv312`；启动脚本用 `.venv312\Scripts\python.exe`。
- `/api/v1/render-engines/{id}/clone` 复制引擎：默认放 `backend/static/_clones/{key}/`，viewer_path `/app/_clones/{key}/index.html`。
- 端口：前端 5173，后端 8000，Node 转换 3001。

## 用户偏好与决策
- 偏好 **蓝色调**（`#3b82f6`）。
- 偏好 **实际能跑通 + 截图验证**，不爱纯文档承诺。
- 数字孪生底座：**禁止自研渲染**，复用现有开源引擎；twin 内复制孤立副本，禁改上游源码/vendors。
-  showcase 页 engine 按钮已裁为 3 个，避免误导客户。
- **官网展示加载体验**：海报纸必须与模型真正可见帧无缝衔接，不能 first-frame 一触发就揭掉海报导致中间黑屏；策略是 first-frame 仅隐藏 spinner、海报纸继续保留，等 `viewer:ready`（或 2.5s 兜底）后再 0.5s 淡出。

## 近期重点
- 修复 `/admin/templates` 引擎版本列表滚动/分页不可见问题。
- 支持通过引擎版本控制创建 `/app/twin-viewer/index.html` 独立副本（复制 `supersplat-viewer26`）。
