# 园区数字孪生看板 `/studio/park-overview` 全链路闭环设计方案（v1.0）

> 目标：把另一个 Agent 已交付的 **Phase 1/2 垂直切片**（路由 + 3D + 红框标注 + 点击 HUD + 本地/后端持久化）升级为截图级「SISPARK 空间现实可视化系统」—— **多格式模型 + 模型内文字标注 + 左/右看板图表 + 真实数据打通 + 后台编辑闭环 + WebView Overlay**。
>
> 截图要素 → 阶段映射：
> - 中央 3D 园区 + G2/D3 楼栋铭牌 → Phase 1
> - 右侧：天气 / 5 日预报 / 环境监测 / 实时告警 → Phase 2
> - 左侧：人流折线 / 车流折线 / 收入占比饼图 → Phase 3
> - 数据真实打通（不再 mock）→ Phase 4
> - 后台配置 → 前端只读渲染闭环 → Phase 5
> - 移动端/桌面端 WebView 叠加原生 UI → Phase 6
> - 模型可换 SPZ/GLB/PLY（多格式体验）→ 贯穿 Phase 0

---

## 0. 闭环总架构（必须理解）

```
┌──────────────┐   配置/数据    ┌────────────────┐   只读渲染    ┌──────────────────┐
│ 后台编辑器    │ ─────────────▶ │ 后端 API        │ ───────────▶ │ /studio/park-     │
│ /admin/park- │   layout+data  │ /api/v1/dashboard│ JSON+实时WS  │ overview (前端)   │
│ overview     │ ◀───────────── │ /park/{id}/...  │ ◀─────────── │ 3D + 看板 overlay │
└──────────────┘   回写配置      └────────────────┘   用户交互     └──────────────────┘
                                          │                        │
                                          ▼                        ▼
                                   park_designs 表           onBuildingClick →
                                   / settings 键值            bridge → 原生 Overlay(Phase6)
```

**闭合定义**：运营在后台拖拽配置面板与数据源 → 存库 → 前端 `/studio/park-overview` 拉取配置与数据 → 渲染 3D+看板 → 用户点击楼栋/图表交互 → 事件上报（可选回写）→ 后台可再调整。**前端不硬编码布局与文案，全部来自后台配置。**

---

## Phase 0 · 模型与数据底座（多格式 + 统一数据源）

**目标效果**：页面加载的是「真实园区/城市模型」，而非蝴蝶；且切换 SPZ/GLB/PLY 都正常，证明多格式体验打通。

**关键改动**
1. `src/web-frontend/src/pages/ParkOverviewStudioPage.tsx`
   - 把 `modelUrl="/models/butterfly.spz"` 改为从后台 `GET /api/v1/dashboard/park/{park_id}` 返回的 `modelUrl + modelFormat`（如 `/static-models/park-g2.glb` / `park.ply` / `park.spz`）。
   - `Base3DViewer` 的 `modelFormat` 由接口下发，不再写死。
2. 准备 1~2 个园区模型放入 `web3D/models/`（GLB + SPZ 各一，验证多格式）。
3. 后端 `dashboard.py` 增加 park 主记录返回：`{ parkId, name, modelUrl, modelFormat, modelTransform, updateTime }`。

**验收**：换 3 种格式模型，页面均能渲染；F2 红框/文字随模型旋转投影正确。

---

## Phase 1 · 3D 场景 + 楼栋文字标注（G2/D3）

**目标效果**：模型上出现「G2 / D3」等**带文字的楼栋铭牌**，点击弹出该楼栋数据；对应截图中央标注。

**关键改动**
1. 扩展 `components/3d/annotations/types/ModelAnnotationTypes.ts`：在 `AnnotationKind` 已有 `pin|rect|text|measure|shape` 基础上，把 `text` 做成**跟随投影的 DOM 标签**（复用 Base3DViewer 已暴露的 `getCamera()/getModelScale()/pickPoint()` 投影逻辑）。
2. `ModelAnnotationEditor.tsx` 新增「新增类型=文字标签」工具，支持输入显示文案（如 G2）。
3. SEED 数据改成园区楼栋数组：`[{ id:'G2', kind:'text', label:'G2', binding:{ source:'rest', endpoint:'/api/v1/dashboard/park/{park}/buildings/G2', fields:[...] } }, ...]`。
4. 点击文字标签 → 右侧 HUD 拉该楼栋数据（沿用现有 `useBindingData` + `restPlugin`）。

**验收**：模型上显示 G2/D3 文字；旋转时铭牌跟随、背面淡出；点击弹出楼栋环境/告警数据。

---

## Phase 2 · 右侧 HUD 多卡片（天气/预报/环境/告警）

**目标效果**：右侧出现 4 张卡片：天气（24°C 多云）、未来 5 日预报、环境实时监测（湿度/风速/UV/能见度/气压/空气质量）、园区实时告警（安防/消防/设备/今日告警数）。对应截图右栏。

**关键改动**
1. 后端 `dashboard_service.py` 扩充 `get_building_metrics` / 新增 `get_park_overview(park_id)` 返回：
   - `weather:{ temp, condition, icon }`
   - `forecast:[{ date, temp, condition } ×5]`
   - `env:{ humidity, wind, uv, visibility, pressure, airQuality }`
   - `alert:{ securityStatus, fireStatus, equipmentStatus, alertCount, list:[...] }`
2. 前端新增右栏组件（建议在 `components/3d/hud/` 下新增，或新建 `components/park/RightPanel/`）：
   - `WeatherCard` / `ForecastCard` / `EnvMonitorCard` / `AlertCard`，均基于已有 `HudPanel` 玻璃容器。
3. `ParkOverviewStudioPage` 改为三栏布局：左(Phase3) / 中(Viewer) / 右(RightPanel)。
4. 数据走 `useBindingData`（mock 先跑通，Phase4 切真实 rest）。

**验收**：右侧 4 卡显示，数据与接口一致；刷新不丢（localStorage + 后端持久化沿用）。

---

## Phase 3 · 左侧看板图表（人流/车流/收入占比）

**目标效果**：左侧出现 3 张图：园区当日人流折线、园区当日车流折线、产业收入占比饼图。对应截图左栏。

**关键改动**
1. 复用/集成 ECharts：项目已有 `admin/modules/dashboard-templates/components/ChartBlock.tsx`（`echarts` line/bar/pie/radar/gauge 已封装）。
   - 方案 A（推荐，遵守原硬约束）：把 `ChartBlock` 抽到 `components/charts/` 公共目录，`ParkOverviewStudioPage` 引用，不改 `dashboard-templates` 源码。
   - 方案 B：在 `components/park/LeftPanel/` 新写 `FlowChartCard` / `RevenuePieCard`，直接 `import * as echarts`。
2. 后端 `get_park_overview` 增加：
   - `flow:{ people:[{t,v}], vehicles:[{t,v}] }`（当日时序）
   - `revenue:[{ name, value }]`（产业收入占比）
3. 左栏组件消费上述数据，主题色沿用项目蓝色调 `#3b82f6`。

**验收**：左侧 3 图渲染，折线/饼图随接口更新；窗口缩放自适应。

---

## Phase 4 · 数据真实打通（mock → rest → ws）

**目标效果**：所有看板/标注数据来自真实后端，非随机 mock；关键指标支持实时推送。

**关键改动**
1. 后端把 `dashboard_service` 的 mock 替换为真实数据源（数据库视图 / 业务 API / IoT 网关）。至少 `get_park_overview` 返回真数据。
2. 前端 `binding` 插件：把 SEED 的 `source:'mock'` 全部切 `source:'rest'`（`restPlugin` 已支持降级 mock，接口 5xx/超时自动回退，不白屏）。
3. （可选增强）新增 `wsPlugin`：`src/web-frontend/src/components/3d/annotations/binding/plugins/wsPlugin.ts`，连 `WS /ws/dashboard/park/{park_id}`，推送刷新人流/告警。

**验收**：停掉 mock 也能出图；断网时自动降级不崩；实时指标每隔 N 秒刷新。

---

## Phase 5 · 后台编辑闭环（admin designer，配置驱动前端）

**目标效果**：运营在 `/admin/park-overview` 后台拖拽配置「哪些面板、数据源、楼栋标注、文案」，保存后前端只读渲染。**这是“整套闭环”的核心。**

**关键改动**
1. 后端新增配置存储：
   - 表 `park_designs(id, park_id, layout_json, bindings_json, updated_at)` 或复用 `settings` 键值。
   - 接口：`GET/PUT /api/v1/dashboard/park/{park_id}/design`。
2. 前端新增 `src/web-frontend/src/admin/modules/park-overview/ParkOverviewDesignerPage.tsx`：
   - 配置左/右面板卡片顺序与可见性；
   - 配置楼栋标注（id/文案/绑定 endpoint）；
   - 配置看板图表的数据源字段映射；
   - 「保存」→ `PUT design`。
3. `ParkOverviewStudioPage` 改为**纯渲染器**：启动时 `GET design` + `GET overview`，按 `layout_json` 渲染三栏与卡片，不再硬编码任何布局/文案/SEED。

**验收**：后台关掉「收入占比」卡片 → 前端立即消失；后台改 G2 文案为「研发楼」→ 前端铭牌更新；刷新保持。

---

## Phase 6 · WebView Overlay 接入（原生叠加可选）

**目标效果**：在 UniApp / RN / Cordova 等混合 App 的 WebView 中加载本页；原生端可在 WebView 之上叠加原生控件（悬浮球、原生告警条、相机 AR），并双向通信。

**关键改动**
1. 前端暴露桥：`src/web-frontend/src/components/park/parkBridge.ts`
   ```ts
   window.__parkBridge = {
     emit(event, payload) { /* webkit.messageHandlers / window.ReactNativeWebView.postMessage */ },
     on(command, cb) { ... }
   };
   // 楼栋点击：__parkBridge.emit('buildingClick', { id:'G2', data })
   // 数据更新：__parkBridge.emit('dataUpdate', overview)
   ```
2. 提供「透明背景模式」：`?overlay=1` 时 `Base3DViewer` 背景透明、隐藏自带顶栏，便于原生端在四周叠原生 UI。
3. 原生端（另行开发，不在本仓库）：监听 `buildingClick` 弹原生详情；通过 `on('focusBuilding', id)` 让 WebView 聚焦某楼栋。

**验收**：App 内 WebView 加载 `/studio/park-overview?overlay=1`，点击 G2 触发原生弹窗；原生悬浮球可命令 WebView 旋转到指定楼栋。

> 注：若目标只是「网页端大屏看板」，Phase 6 可省略——截图本身就是 Web 内容，HTML overlay 已覆盖。仅在需要「原生控件叠在 WebView 上」时才做。

---

## 关键攻坚：空间标注内核（最高优先级，决定成败）

把所有“模型+数据看板”产品的共同底座抽象出来：**围绕模型坐标层级（Hierarchy）+ LOD 的空间标注系统**。这是整条链路最难、也最必须做好的部分。图表（ECharts）、面板布局都是易事；难在“标注稳定贴在模型正确坐标上，且可分层、可随相机 LOD 显隐、按模型存储编辑”。

### 为什么难（开源底座的先天限制）
1. **3DGS 高斯泼溅没有干净表面**：Spark 的 SplatMesh 是点云，raycast 拾取是近似的，没有 mesh 那样的三角面法线/表面。标注锚点（“贴在 G2 楼”）在点云上天然模糊。
2. **无场景图（Scene Graph）**：splat/mesh 导入后是一整坨点/网格，没有 park→building→floor→device 的层级。层级必须我们在数据层自己建。
3. **坐标帧一致性**：每个模型有 `modelTransform`（旋转/缩放/位移校正）。标注若存世界坐标，模型一旦被后台纠正朝向就会漂；必须统一存“模型局部坐标”或随 transform 联动。
4. **遮挡/深度**：splat 没有现成深度缓冲，背面淡出只能靠启发式（现有代码已这么做）。
5. **格式耦合**：同一栋楼用 GLB 和用 SPZ 两套坐标不通用，换格式要重新锚定。
6. **iframe 路径不可标注**：SOG 走 SuperSplat iframe 是黑盒，无法精确叠 DOM 标注。→ 标注类模型必须走 Base3DViewer+Spark（与项目铁律一致）。

### 攻坚方案（在开源基础上把内核做扎实）
- **标注类模型走 Base3DViewer（Spark 负责 splat + Three.js 负责 mesh，共享同一 THREE 相机）**：相机可控 → DOM 标注可投影。判定准则是「相机是否可控」而非「是否 Spark」。**仅 SOG 打包单文件(.sog) 是 iframe 黑盒需先解包为流式 meta.json+webp 再入 Base3DViewer**；SPZ/PLY/GLB/STL/OBJ/json+webp 流式均可在 Base3DViewer 内标注（详见 `annotation_multi_format_tech_plan.md`）。
- **坐标存储规范**：标注 `pos` 存**模型局部坐标**（应用 modelTransform 之前）；渲染时 `worldPos = applyTransform(localPos, modelTransform)`，后台改朝向标注自动跟随。
- **层级数据模型** `AnnotationNode`：`{ id, modelId, parentId, level, pos:[x,y,z], type, label, binding:{source,endpoint,fields}, minDist, maxDist, sortOrder }`。park 为 root，building→floor→device 逐级 parent。
- **LOD 显隐**：渲染器按 `camera.distance` 与节点 `level/minDist/maxDist` 决定显示哪一层（远看楼栋、近看设备）；现有 rect 已有距离淡出，扩展为多级。
- **拾取增强**：splat 用 `pickPoint` 近似 + 吸附到最近 `building` 质心（质心预存在模型空间），降低点云抖动。
- **后台按模型存储/编辑**：`model_annotations` 表（model_id 维度），admin 页面列出该模型全部节点，可改名/改绑定/改层级，**坐标由前端 Studio 点击落点后回写**，后台只做“元数据与绑定”编辑（不要求后台有 3D 编辑器，务实）。
- **前端 Studio 即落点工具**：点模型→生成 node→保存后端；运营在 admin 改文案/数据源，不必重落点。

### 优先级结论
- 图表/面板（Phase 2/3）= 易，ECharts 现成。
- 真实数据（Phase 4）= 中，依赖数据源。
- **空间标注内核（本段）= 最难且必须率先做扎实**，建议插在 Phase 0 之后作为 **Phase 1.5 Annotation Core**，是所有“模型+数据”产品的复用底座。做不好，后面再漂亮的看板也是“飘在空中的标签”。

## 与原 Phase 1/2 的关系 & 硬约束处理

- **可复用资产**（不要重写）：`Base3DViewer` / `ModelLoader`（多格式）、`ModelAnnotationEditor` + `ModelAnnotationTypes`、`useBindingData` + `restPlugin`、`HudPanel` 玻璃容器、`ChartBlock`（ECharts）。
- **原硬约束**「不影响 annotation-editor / dashboard-templates / Base3DViewer」在 Phase 1–4 仍尽量遵守（只新增文件 + 单文件改 `ParkOverviewStudioPage`）。
- **Phase 3 需要**把 `ChartBlock` 提成公共组件或新写 `LeftPanel`，这属于合理扩展，需放松「零改 dashboard-templates」约束，但用新增目录方式避免回归。
- **Phase 5** 必须新增后台配置页与接口，是闭环的关键，优先级最高。

## 阶段投入估算（相对）

| 阶段 | 工作量 | 风险 | 是否阻断截图效果 |
|---|---|---|---|
| Phase 0 模型底座 | 小 | 低 | 是（无真模型则不像园区） |
| Phase 1 楼栋文字标注 | 中 | 中（投影跟随） | 是（截图中央 G2/D3） |
| Phase 2 右侧 4 卡 | 中 | 低 | 是（右栏） |
| Phase 3 左侧 3 图 | 中 | 低 | 是（左栏） |
| Phase 4 真实数据 | 大 | 中（依赖真实数据源） | 否（mock 也能出图） |
| Phase 5 后台闭环 | 大 | 中 | 否（前端可先用内置默认配置） |
| Phase 6 WebView | 中 | 中（需原生配合） | 否（纯 Web 不需要） |

**最小可达截图效果路径**：Phase 0 + 1 + 2 + 3（数据先用 mock/rest 降级）。Phase 4/5/6 是“真打通 + 真闭环 + 原生叠加”的增强。
