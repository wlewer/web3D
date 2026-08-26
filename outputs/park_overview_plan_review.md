# 主落地方案 · 自审与补强报告（Plan Review v1.1）

> 目的：对 `park_overview_master_plan.md` 做**红队自审**——找出"草率、不真实、达不到商业要求"的点，特别是可扩展性（组件/插件）与外部 API/插件/SDK 接入，避免闭门造车。
> 审查基准：真实代码核实（tenant 中间件、binding 插件契约、dashboard_service 接缝、models_3d 字段）。
> 日期：2026-08-23

---

## 1. 审查结论

**核心结构（单配置表 + 6 阶段 + 复用资产）是稳的，但存在 6 个"商业化致命"薄弱点，必须补强后才能动手：**

| # | 薄弱点 | 风险等级 | 一句话 |
|---|---|---|---|
| P1 | 数据源网关层缺失：只写"接缝换真实数据"，没定义**外部 API/SDK/业务库怎么接入** | 🔴 致命 | 看板全是假数据=无人使用 |
| P2 | 渲染分发是 if/else 硬编码：标注/区块/媒体加新类型要改核心文件 | 🔴 致命 | 违背可扩展，违背"组件/插件预留" |
| P3 | 纯全景模式标注**没有锚点方案**（模型局部坐标失效） | 🟠 高 | M2 会卡住 |
| P4 | 缺 `model_transform`（全景+模型融合校准）与**多租户隔离** | 🟠 高 | 商业完整性问题 |
| P5 | 缺**预览模式**与**配置导入导出**（运营闭环不完整） | 🟡 中 | 运营效率 |
| P6 | 缺**业务场景剧本**与**性能预算**（"做什么功能达到怎样效果"未定义） | 🟡 中 | 目标漂移 |

---

## 2. 补强方案（P1-P6 逐项）

### P1 · 数据源网关层（外部 API / 插件 / SDK 接入）——🔴 必须先行

**问题**：方案只说"接缝处替换真实 IoT"，但真实数据从哪来没定义。商业上最致命——看板数据是假的，甲方一眼看穿。用户点名"外部链接调用的数据 api、插件、sdk"。

**方案**：后端新增 `DataSourceGateway`（**与资源工具域 §6.3 一致：前端禁直连，Key 全部后端持有**）：
```
DashboardDataSource 接口（backend/app/services/datasource/__init__.py）
  fetch(parkId, metric, timeRange, params) → DataPoint[]

适配器（可插拔，注册表模式）：
├─ mockAdapter     现状（deterministic + 时间桶微变）
├─ sqlAdapter      查业务库视图（MES/ERP 已有关联查询经验）
├─ apiAdapter      外部 REST API（和风天气/心知天气/告警平台）
├─ sdkAdapter      第三方 SDK（腾讯云 IoT Hub / 涂鸦 IoT / 地图 SDK）
└─ wsAdapter       实时推送（WS 长连接）
```
- **前端扩展**：`AnnotationBinding.source` union 加 `'api' | 'sdk'`（types.ts:103，一行）+ binding/plugins/ 新增 `apiPlugin.ts / sdkPlugin.ts`（复用 buildApiUrl 纪律）。
- **后端网关**：`/api/v1/datasource/{source}/query`（后端代调外部，防 Key 泄露）——Key 存 `settings`/环境变量，**不进前端**。
- **真实落地示例**：
  - 天气/环境：和风天气 API（apiAdapter，30 分钟缓存）
  - 告警：业务告警库/外部告警平台（sqlAdapter 或 apiAdapter）
  - 实时人流/设备：IoT 平台 SDK（sdkAdapter）+ wsPlugin 推送
- **落点**：`backend/app/services/datasource/`（新目录）+ `binding/types.ts` + `binding/plugins/`

### P2 · 渲染/插件注册表（标注/区块/媒体）——🔴 必须先行

**问题**：`AnnotationLayer` 用 `ann.type === 'rect'` 分流（if/else）、`DashboardBlock.type` 是 union、`media.type` 将也是 union——**每加一种新类型都要改核心文件**，正是"闭门造车"的根源。

**方案**：引入轻量注册表（纯 Map，不引第三方）：
```
AnnotationRendererRegistry   kind('pin'|'rect'|...) → { Project, Render }   // 标注可插拔
BlockRendererRegistry        blockType → React.Component                    // 看板区块可插拔
MediaRendererRegistry        mediaType → React.Component                    // 多媒体可插拔
DatasourcePlugin             source → plugin                                // 已有契约，继续扩展

注册 API（供外部扩展/未来插件调用）：
  registerAnnotationRenderer('arrow', ArrowRenderer)
  registerBlockRenderer('heatmap', HeatmapBlock)
  registerMediaRenderer('ar', ARMedia)
```
- **改造**：`AnnotationLayer` 分流处改为查注册表（**保留默认分支 → 零回归**）；`AnnotationPopup` 按 MediaRendererRegistry 分发；看板新区块类型注册即用。
- **收益**：未来加"3D 箭头/路径/热力/AR 锚点"标注、加"视频墙/地图/排行榜"区块、加"AR 预览"媒体——**全部新增文件，不碰核心**。
- **落点**：`src/web-frontend/src/components/3d/annotations/registry.ts` + `park/blocks/registry.ts` + `annotations/media/registry.ts`

### P3 · 双锚定坐标（model / panorama spherical）

**问题**：标注 `position` 是**模型局部坐标**（PH3-A 纪律）。纯全景模式（无模型）没有模型可锚 → 需要**球面坐标**（yaw/pitch）。

**方案**：
```
ModelAnnotation.anchor?: 'model' | 'panorama'    // 默认 'model'（零回归）
panorama 锚定：spherical: { yaw, pitch, dist }   // 相对相机初始朝向
AnnotationLayer 投影：anchor==='panorama' → 相机 yaw/pitch 差值投影（新增分支，不碰 model 分支）
```
- **落点**：types.ts + AnnotationLayer 新增分支 + designer 落点工具支持两种模式

### P4 · model_transform_json + 多租户隔离

**问题**：①全景+模型融合时模型的位置/缩放/朝向需要校准（方案只提了标注内核的 modelTransform 概念，design 表没字段）；②后端已有 tenant 机制，配置应隔离。

**方案**：
- `park_designs` 增加字段：`model_transform_json`（`{position, rotation, scale}`，designer SceneTab 可调）、`tenant_id`（复用 TenantResolver：X-Tenant-ID/JWT 自动注入，零新代码）
- **落点**：表字段 + SceneTab

### P5 · 预览模式 + 配置导入导出

**问题**：draft→published 有了，但运营需要"不发布先看效果"；配置需要备份/迁移/模板复用。

**方案**：
- `GET /design?status=draft&preview=1`（studio 预览态拉 draft）
- `GET /design/export` + `POST /design/import`（JSON 文件，复用标注 exportJSON 思路）
- 园区预置模板 `PARK_TEMPLATES`（天气/环境/告警/人流/车流/收入）可一键套用再微调
- **落点**：API + designer 按钮

### P6 · 业务场景剧本 + 性能预算

**问题**：用户问"整个闭环做什么功能达到怎样效果"——需要**端到端业务剧本**定义，否则各阶段目标漂移。

**业务剧本（3 个角色）**：
1. **运营（后台）**：选模型/全景 → 落点标注（配层级/LOD/多媒体）→ 拖拽看板（配数据源）→ 预览 → 发布
2. **访客（studio）**：打开大屏 → 全景环绕 + 模型 + 数字标注 → 点击标注弹多媒体/数据 → 看板实时刷新
3. **运维（数据）**：数据源接真实 API/SDK → 网关自动降级 → 告警推送

**性能预算**：
| 指标 | 上限 | 保障 |
|---|---|---|
| 标注数（LOD 可见） | 200 | rAF 投影 + 5 帧遮挡降频（已有） |
| 看板卡片 | 50 | ChartBlock 懒渲染 |
| 数据轮询 | 每绑定 5s | AbortController（已有） |
| design 拉取 | 启动 1 次 + 发布后刷新 | 本地缓存 |

---

## 3. 修订后架构图（v1.1）

```
┌─────────────────────── 前端（studio / designer）───────────────────────┐
│  标注渲染注册表 │ 看板区块注册表 │ 媒体渲染注册表 │ 数据源插件(rest/ws/api/sdk) │
└───────────────┬───────────────────────────────────────────────────────┘
                │ 只读渲染（design 驱动） / 编辑保存
┌───────────────▼───────────────────────────────────────────────────────┐
│  后端 API                                                             │
│  ├─ /dashboard/park/{id}/design            （layout/annotations/bindings/scene）│
│  ├─ /dashboard/park/{id}/overview          （聚合数据）                │
│  └─ /datasource/{source}/query             （数据源网关，Key 隔离）      │
└───────────────┬───────────────────────────────────────────────────────┘
                │
┌───────────────▼───────────────────────────────────────────────────────┐
│  数据源网关 DataSourceGateway（后端持有 Key，前端不直连）                │
│  mockAdapter │ sqlAdapter(业务库) │ apiAdapter(天气/告警API) │ sdkAdapter(IoT SDK) │ wsAdapter │
└───────────────────────────────────────────────────────────────────────┘
```

---

## 4. 对 master_plan 的修订清单

| 位置 | 修订 |
|---|---|
| §1.1 表 | 加 `model_transform_json`、`tenant_id` 字段 |
| §2 API | 加 `/datasource/{source}/query`、`/design/export\|import`、`GET design?preview=1` |
| §3.1 新增文件 | 加 `services/datasource/`（后端）、`annotations/registry.ts`、`blocks/registry.ts`、`media/registry.ts` |
| §3.3 数据动态 | 数据源扩展 api/sdk + 网关说明 |
| §4 阶段表 | M0 加"注册表骨架"（P2 先行）；M3 加绑定可视化含 api/sdk；M4 加双锚定（P3） |
| §5 风险 | 加"外部 Key 泄露"（网关隔离）、"第三方 SDK 依赖" |
| 新增 §9 | 本审查报告引用 |

---

## 5. 结论

方案**从"能跑的演示"升级为"商业可信的闭环"**，关键在于两个 🔴 补强**必须先做**：
1. **P1 数据源网关**——真实数据接入协议，否则一切看板是空中楼阁
2. **P2 渲染注册表**——可扩展性底座，否则每加一个功能都改核心（闭门造车）

P3-P6 在对应阶段内补入即可。**建议 M0 启动时同时埋好 P2 注册表骨架（~0.5 天），M3 时 P1 网关上线**。
