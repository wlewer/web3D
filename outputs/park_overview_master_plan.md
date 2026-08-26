# 园区数字孪生大屏 · 主落地方案（Master Plan v1.0）

> 目标：把 `/studio/park-overview` 从"演示切片"做成**商业顶尖的完整功能闭环**——360 全景 + 3D 模型 + 多媒体标注 + 看板拖拽 + 后台自由编辑 + 持久化发布。
> 原则：**复用不重写**（已核实：`models_3d` 模型库、`dashboard-templates` 拖拽编辑器、`binding` 插件契约、PH3-A 标注内核、后端 service 分层全都在）。每一阶段可独立验收、不互相阻塞。
> 本文档 = 唯一执行依据；设计维护在 `docs/02-设计文档/`，实现推进按 §4 阶段表。
> 日期：2026-08-23 · 版本 v1.0

---

## 0. 总览

### 0.1 目标效果（对齐截图 SISPARK）
中央 360 实景全景 + 3D 园区模型浮于其上 + 楼栋数字标注（分层 LOD、多媒体内容框）+ 左/右看板图表（后台可拖拽配置）+ 运营后台一键发布 → 前端只读渲染。

### 0.2 数据流（闭环定义）
```
/admin/park-overview（后台编辑器）
  ├─ 模型/全景配置 ──┐
  ├─ 标注落点编辑 ──┤  PUT /api/v1/dashboard/park/{id}/design
  ├─ 看板拖拽布局 ──┤
  └─ 数据绑定映射 ──┘            │
                                 ▼
                      park_designs 表（JSONB/JSON 配置）
                                 │
                    GET /api/v1/dashboard/park/{id}/design
                                 ▼
  /studio/park-overview（前端只读渲染）：全景+模型+标注+看板
```

### 0.3 复用资产清单（已核实存在，禁止重写）
| 资产 | 位置 | 用途 |
|---|---|---|
| 模型库表 `models_3d` | backend/app/models/model.py | model_url/format(含 sog/streaming)/metadata_json |
| 标注内核（层级/LOD/坐标纪律） | ModelAnnotationTypes.ts + AnnotationLayer.tsx | PH3-A 已交付 |
| binding 插件契约 | components/3d/annotations/binding/ | mock/rest 已实现，ws 预留 |
| 看板拖拽编辑器 | admin/modules/dashboard-templates/DashboardEditorPage.tsx | x/y/w/h 拖拽（dragState 已实现） |
| 图表组件 ChartBlock | dashboard-templates/components/ChartBlock.tsx | 6 种图表 |
| 后端 service 分层 | backend/app/services/dashboard_service.py | 数据 + 5s 时间桶微变 |
| 转换接口 | model_convert.py auto-convert-full | sog→streaming |
| 前端路由 | App.tsx `/studio/*` + `/admin/*` | 挂载点已备 |

---

## 1. 数据库设计（字段级）

### 1.1 新表 `park_designs`（核心配置表，SQLite JSON 列）

| 字段 | 类型 | 说明 | 默认 |
|---|---|---|---|
| id | String(36) PK | uuid | uuid4 |
| park_id | String(50) unique | 园区标识（demo） | — |
| name | String(255) | 园区名称 | — |
| model_id | String(36) FK→models_3d.id | 绑定的 3D 模型（可空=纯全景） | null |
| panorama_url | String | 360 全景图 URL（可空=纯模型） | null |
| background_color | String(9) | 无全景时背景色 | '#07070d' |
| layout_json | JSON | 看板布局（DashboardBlock[] 左右栏卡片） | [] |
| annotations_json | JSON | 标注树（ModelAnnotation[] 含层级/LOD/媒体） | [] |
| bindings_json | JSON | 数据绑定映射（endpoint+fields+refreshCards） | {} |
| status | String(16) | draft / published | draft |
| model_transform_json | JSON | 全景+模型融合校准 {position,rotation,scale} | null |
| tenant_id | String(36) | 租户隔离（复用 TenantResolver 自动注入） | null |
| version | Integer | 乐观锁版本号 | 1 |
| updated_at | DateTime | 最后更新 | now |

**设计说明**：
- 一张表装全部配置（布局/标注/绑定/场景），发布=`status` 置 published，studio 只读拉 published。
- 标注**不单独建表**（先简后繁）：`annotations_json` 整树存储，与 PH3-A 的 `ModelAnnotation` 类型一一对应；后续量大再拆 `model_annotations` 表。
- SQLite JSON 列即可（SQLAlchemy JSON 类型），无迁移成本。

### 1.2 复用 `models_3d`（模型库，零改动）
已核实字段：`model_url / format('glb','gltf','fbx','obj','ply','splat','stl','spz','sog','compressed.ply','streaming') / thumbnail_url / metadata_json / tags`。
- **模型切换**（Phase0/M3）：读 `GET /api/v1/models` 列表 → 顶栏下拉切换 → `design.model_id` 更新。
- **标注持久化**（M4）：沿用 `metadata_json.annotations`（页面现有 PUT 通道，零新代码）。
- **多格式**：`format='streaming'` 指向 meta.json（sog 转换产物）；原生 spz/glb/ply 直连。

### 1.3 素材表 `media_assets`（M1 新增，可选先不做表）
| 字段 | 类型 | 说明 |
|---|---|---|
| id | String(36) PK | uuid |
| url | String | /uploads/xxx |
| kind | String(16) | image/video/audio/iframe |
| name | String(255) | 素材名 |
| size | BigInteger | 字节 |
| created_at | DateTime | — |

> M1 可先不做表：直接 `POST /api/v1/media/upload` 落 `uploads/` + 返回 URL，标注里存 URL 即可。表在素材量大时再补。

---

## 2. 后端 API 设计（新增/复用）

| 接口 | 方法 | 阶段 | 说明 |
|---|---|---|---|
| `/api/v1/dashboard/park/{id}/design` | GET | M3 | 拉取 published 配置（layout/annotations/bindings/scene） |
| 同上 | PUT | M3 | 保存配置（draft） |
| `/api/v1/dashboard/park/{id}/design/publish` | POST | M5 | draft→published 发布 |
| `/api/v1/dashboard/park/{id}/design/export` | GET | M5 | 配置导出 JSON（备份/迁移/模板复用） |
| 同上 `/import` | POST | M5 | 配置导入 |
| `/api/v1/dashboard/park/{id}/design?preview=1` | GET | M5 | 预览态拉 draft |
| `/api/v1/datasource/{source}/query` | POST | M3 | **数据源网关**（后端代调外部 API/SDK，Key 隔离） |
| `/api/v1/dashboard/park/{id}/overview` | GET | M3 | 园区聚合数据（weather/flow/revenue/alert，接缝替换真数据源） |
| `/api/v1/dashboard/park/{id}/buildings/{bid}` | GET | ✅已有 | building 级数据 |
| `/api/v1/media/upload` | POST | M1 | 素材上传（uploads/） |
| `/api/v1/models` | GET | M3 | 模型库列表（下拉） |
| `/api/v1/settings/model-convert/auto-convert-full` | POST | Phase0 | sog→streaming（已有） |

**Service 落点**：`DashboardService` 新增 `get_park_design/save_park_design/publish`；`dashboard.py` router 扩展（同域，不新建平行文件）。

---

## 3. 前端模块设计

### 3.1 新增文件（全部新增，不碰禁区）
```
src/web-frontend/src/
├─ components/3d/annotations/media/           # M1 多媒体渲染（新增目录）
│  ├─ MediaImage.tsx / MediaVideo.tsx / MediaAudio.tsx / MediaIframe.tsx
│  └─ registry.ts                             # ★ 媒体渲染注册表（P2，可插拔）
├─ components/3d/annotations/registry.ts      # ★ 标注渲染注册表（P2：kind→组件/投影）
├─ components/3d/scene/                       # M2 场景层（新增）
│  └─ PanoramaBackdrop.tsx                    #   全景背景（panoramaUrl→texture）
├─ park/blocks/registry.ts                    # ★ 看板区块注册表（P2：blockType→组件）
├─ admin/modules/park-overview/               # M3-M5 后台设计器（新增）
│  ├─ ParkDesignerPage.tsx                    #   总容器（4 Tab）
│  ├─ SceneTab.tsx                            #   模型/全景/背景/变换校准
│  ├─ AnnotationTab.tsx                       #   标注落点/层级/LOD/内容（含双锚定）
│  ├─ LayoutTab.tsx                           #   看板拖拽（复用 DashboardEditorPage 内核）
│  └─ BindingTab.tsx                          #   数据源 endpoint/fields 映射（rest/api/sdk/ws）
backend/app/services/datasource/              # ★ P1 数据源网关（新增）
│  ├─ __init__.py                             #   DashboardDataSource 接口 + 注册表
│  ├─ mock_adapter.py / sql_adapter.py / api_adapter.py / sdk_adapter.py / ws_adapter.py
└─ api/v1/datasource.py                       #   POST /datasource/{source}/query（Key 隔离）
```

### 3.2 改动文件（最小化）
| 文件 | 改动 | 阶段 |
|---|---|---|
| `ModelAnnotationTypes.ts` | 加 `media?` 字段（type/url/poster/caption） | M1 |
| `AnnotationPopup.tsx` | 按 media.type 分发渲染 | M1 |
| `Base3DViewer.tsx` | 加 `panoramaUrl?` prop → scene.background 纹理 | M2 |
| `ParkOverviewStudioPage.tsx` | SEED 移除，改为 `useDesign(design)` 驱动 | M3 |
| `HudDashboard.tsx` | PARK_BLOCKS 改由 design.layout_json 下发 | M3 |
| `dashboard.py / dashboard_service.py` | design 三接口 + overview | M3 |
| `App.tsx` | 注册 `/admin/park-overview` 路由 | M3 |

### 3.3 数据动态（数据流设计）
- **实时**：`wsPlugin`（binding/types 已预留）→ WS `/ws/dashboard/park/{id}`，推送人流/告警刷新。
- **轮询**：`useBindingData` 5s rest 轮询（已有，AbortController 防泄漏）。
- **外部数据**：`source:'api'|'sdk'`（新增）→ 前端只发请求，**后端 DataSourceGateway 代调**外部 API/SDK（Key 隔离，前端零 Key）。
- **降级**：restPlugin 5xx/超时自动回退 mock（已有，不白屏）。
- **确定性**：`dashboard_service` 的 deterministic base + 时间桶微变（已有，`# 接缝` 注释处换真实数据源）。

---

## 4. 阶段实施表（每阶段：做到什么程度 + 任务 + 验收）

### M0 · Phase0 模型底座（复用 models_3d）
**做到**：studio 顶栏出现模型下拉（读 `/api/v1/models`），切换 spz/glb/ply/streaming 均正常加载；标注随模型切换重投影。
任务：① 顶栏 ModelSwitcher 组件；② modelId→modelUrl/format 解析；③ sog 转流式（auto-convert-full）产出 streaming 记录。
**验收**：切换 3 种格式模型页面正常、标注跟随。

### M1 · 多媒体弹窗（视频/图片/音频/iframe）
**做到**：标注内容框可配置并渲染 video/audio/image/iframe；素材可上传。
任务：① `media` 字段类型；② 4 个 media 组件；③ AnnotationPopup 分发；④ `POST /api/v1/media/upload`。
**验收**：点击 pin 弹窗内播放视频/音频、显示图片/嵌入页。

### M2 · 360 全景背景
**做到**：全景图作场景背景（模型浮于其上），可配置切全景/纯模型/全景+模型。
任务：① `panoramaUrl` prop；② 用 `public/panoramas/workshop.jpg` 实测 Spark 背景纹理；③ 若纹理不生效→备选 CSS 全景层 + 透明 WebGL。
**验收**：拖拽镜头可见全景环绕 + 模型 + 标注投影正确。

### M3 · 看板拖拽 + 配置下发（后台闭环核心）
**做到**：`/admin/park-overview` 可拖拽配置左右栏卡片（复用 DashboardEditorPage 拖拽内核）+ 绑定数据源；studio 只读渲染后端配置，不再硬编码 SEED/PARK_BLOCKS。
任务：① park_designs 表 + design 三接口；② ParkDesignerPage 4 Tab；③ LayoutTab 复用拖拽；④ studio 改 useDesign；⑤ 左栏图表（ChartBlock 复用）。
**验收**：后台关掉"收入占比"→ 前端立即消失；改 G2 文案 → 铭牌更新；刷新保持。

### M4 · 标注编辑器（落点/拖拽/层级/LOD）
**做到**：后台可点击模型落点、拖拽微调坐标、配置层级树（parentId/level）、LOD 数值（minDist/maxDist）、内容框。
任务：① AnnotationTab（复用 `pickPoint` + Editor 编辑模式）；② 标注持久化 → `metadata_json.annotations` / design.annotations_json；③ 层级树 UI。
**验收**：后台落点→保存→studio 显示；LOD 数值生效。

### M5 · 持久化闭环（发布/预览）
**做到**：draft/published 双态；发布后 studio 拉 published 渲染；版本号防并发覆盖。
任务：① publish 接口；② studio 只读 published；③ 版本乐观锁。
**验收**：draft 编辑不影响线上；发布后刷新一致。

---

## 5. 风险与对策

| 风险 | 等级 | 对策 |
|---|---|---|
| Spark 渲染器不绘制 scene.background 纹理 | 中 | M2 先实测；备选 CSS 全景层 + 透明 WebGL |
| SQLite JSON 并发写 | 低 | 单园区低并发；version 乐观锁 |
| 后端端口 8000 被 LifeVision 占用 | 低 | 临时 8010 验证，不杀他进程 |
| 基线 tsc 错误（admin/ai、agent） | 低 | 既有技术债，不阻塞本方案（已 grep 确认零引用） |
| sog 单文件需转换才能进 Base3DViewer | 中 | auto-convert-full 转 streaming（已有）；内核格式无关不受影响 |

---

## 6. 看板库 / 模型库策略

- **看板库**：`dashboard-templates` 已有模板系统（DASHBOARD_TEMPLATES）；新增"园区预置模板集"（天气/环境/告警/人流/车流/收入 6 卡）作为 PARK_TEMPLATES，后台一键套用再微调。
- **模型库**：`models_3d` 表 + `models/` 目录 + `/static-models` 静态服务（已核实白名单含 sog/glb/ply/spz）；转换链 `sog→streaming` 已有接口。多格式体验=模型库 dropdown。

---

## 7. 验证策略（QA 节点，每阶段强制）

1. `tsc -b`：改动文件零错误（基线错误忽略并记录）。
2. Vite 转换产物 grep 新符号 + 页面 200。
3. curl 新接口（design/overview/media）200 + 数据形状正确。
4. 浏览器评测：截图反馈（用户 QA 验收）。
5. 回归红线：`annotation-editor` 编辑器逻辑 / `dashboard-templates` 源码 / `Base3DViewer` 渲染 / `models.py` 均不触碰（新增文件 + 单文件最小改动）。

---

## 9. v1.1 补强（方案自审结论）

见 `outputs/park_overview_plan_review.md`。核心 6 补强：**P1 数据源网关（外部 API/SDK 接入，防假数据）🔴、P2 渲染/插件注册表（可扩展底座）🔴、P3 双锚定坐标（全景球面锚）、P4 model_transform+多租户、P5 预览+导入导出、P6 业务剧本+性能预算**。P1/P2 必须在 M0/M3 前置埋好。

---

## 10. 实施顺序与依赖

```
M0(模型底座+注册表骨架P2) ─┐
M1(多媒体，注册表驱动)     ─┤ 独立，任意顺序
M2(全景，双锚定P3)        ─┤
M3(看板拖拽+数据源网关P1)  ─┤← 依赖 M0(模型下拉) 与 design 接口
M4(标注UI)               ──┘← 依赖 M3(design 通道)
M5(持久化+发布+导入导出)    ← 依赖 M3/M4 存储
```
**建议**：M0 → M1 → M2 → M3 → M4 → M5，每步交付即验收，不回头。
