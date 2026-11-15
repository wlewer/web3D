# 园区空间现实可视化大屏 · 落地方案

> **目标**：在 web3D 内复现 SISPARK 苏州工业园区空间现实可视化系统的视觉与交互体验：
> 中央实景 + 左右浮动玻璃看板 + 红色矩形热点 + 顶部水印。
>
> **原则**：复用已有底座（Base3DViewer / Spark / AnnotationLayer / ChartBlock），**只新增必要的 UI 容器 + 矩形热点类型**，不重写渲染管线。沿用 8/20~8/22 已确立的"先看设计→确认→再写代码"纪律。

---

## 1. 截图元素 → web3D 现有组件 / 缺口映射

| 截图区域 | 视觉特征 | web3D 已有底座 | 状态 | 落地点 |
|---|---|---|---|---|
| 中央实景（航拍/街景/卫星大图） | 巨型地理图，相机环绕 | Base3DViewer + SparkRenderer（3DGS） | 已有但缺底图 | **决策项 A：底图选型**（3DGS / OSGB 倾斜 / 街景球 / 静态卫星大图） |
| G1/G2 红框 + 楼栋号 | 3D 矩形热点 + 顶部矩形标签 | AnnotationLayer（现支持 Pin/Sphere） | **P0 缺口** | 新增 `RectAnnotation` 类型（继承 ModelAnnotation 扩展 position+size） |
| 顶部"08:48 \| 2026/08/23"水印 | 右上角文字 + 半透明背景 | — | **P1 缺口** | `HudTopBar` 组件 |
| 左侧 3 个玻璃看板卡（折线+折线+饼图） | 半透明 + backdrop-filter blur 12px + 内 padding | ChartBlock（admin/dashboard-templates） | 已有但样式不匹配 | 包装 `HudChartCard`（基于 HudPanel + ChartBlock） |
| 右侧 4 个玻璃看板卡（24℃大字/5日预报/环境监测/告警） | 同玻璃质感 | — | **P0 缺口** | `HudMetricCard` + `HudForecastCard` + `HudAlarmCard` |
| 左侧"03"小水印 | 图片左下角来源水印 | — | 简单 | CSS 即可 |

**一句话总结**：8 件视觉元素，**4 件已有底座**（只需适配样式），**4 件是缺口**（3 个 HUD 容器组件 + 1 个矩形热点扩展）。

---

## 2. 缺口拆解（缺口先打补丁，组件再组合，避免提前耦合）

### 缺口 1 · `HudPanel` 玻璃质感容器（最高复用）
- **路径**：`src/web-frontend/src/components/3d/hud/HudPanel.tsx`
- **职责**：接收 title/icon/children，输出左侧/右侧浮动列内的单卡片
- **样式基线**：
  - `background: rgba(15, 23, 42, 0.55)`（暗色透出 3D 场景）
  - `backdrop-filter: blur(14px) saturate(140%)`
  - `border: 1px solid rgba(255,255,255,0.08)` + 1px 内描边阴影
  - `border-radius: 12px`
  - 标题 13px / 600 / `#fff`，右上角内 4px 装饰条
- **可复用 `AnnotationPopup` 的定位策略**（absolute 浮在 3D canvas 上），但面板属"屏幕坐标"而非"世界坐标"——位置由 layout 决定，不是每帧投影。
- **预计新增**：~80 行（容器 + 样式 + 标题/footer slots）

### 缺口 2 · `HudStack` 浮动列容器
- **路径**：`src/components/3d/hud/HudStack.tsx`
- **职责**：左/右两列 gap 卡片堆叠；定死 `pointer-events: none` 外层 + `pointer-events: auto` 内层卡片，避免遮 3D 交互
- **可选 prop**：`side: 'left' | 'right'` / `gap: number`
- 适配截图：[左列 3 卡片 / 右列 4 卡片]

### 缺口 3 · `HudChartCard` 看板图卡
- **路径**：`src/components/3d/hud/HudChartCard.tsx`
- **职责**：基于 HudPanel 容器，复用 chartBlock 组件（charts 复用 dashboard-templates/ChartBlock 的 ECharts 适配）；通过 `chartBlockType: 'line' | 'pie' | 'metric' | 'forecast' | 'list'` 控制内部渲染
- **数据契约**：纯 mock JSON（开发期）/ `useParkDashboard` hook 拉真实接口（联调期）

### 缺口 4 · `RectAnnotation` 矩形热点类型（核心创新）
- **扩展**：`src/components/3d/annotations/types/ModelAnnotationTypes.ts` 新增：
  ```ts
  interface RectAnnotation extends BaseAnnotation {
    kind: 'rect';
    /** 矩形锚点（一般是矩形中心或左下角，对应世界坐标） */
    anchorWorld: THREE.Vector3;
    /** 矩形尺寸（世界单位，meter） */
    sizeWorld: { width: number; height: number };
    /** 朝向：默认贴垂直于世界 Y 轴（适合楼栋外立面） */
    orientation?: 'facing-camera' | 'y-axis-perp' | 'custom';
    /** 边缘像素 = max(2, 8/scaleFactor) 防止过远变太细 */
  }
  ```
- **复用**：AnnotationLayer 1.2.0 的 rAF 投影管线、遮挡降频（5 帧 raycast）、背面隐藏、自然缩放（0.4~2.5）—— **不动 rAF**，新增每帧额外计算"矩形 4 顶点的世界投影 → 屏幕 2D 矩形 → 写 style.left/top/width/height"
- **新增标注编辑器**：`RectAnnotationEditor.tsx`（基于 `ModelAnnotationEditor`，复用主流程，加"矩形拉框"工具）
- **预计新增**：~200 行（types + AnnotationLayer 分支 + 编辑器）

---

## 3. 中央实景底图 · 四选一拍板

> **强烈建议以"决策项 A"在 Phase 0 与用户确认**。四选一是不同形态的工程量级，影响整套系统。

| 选项 | 形态 | 接入成本 | 旋转自由度 | 适合场景 | 风险 |
|---|---|---|---|---|---|
| **A1 · 3DGS 大场景** | SparkRenderer 加载 SPZ/PLY 大场景 splat | 中（已有管线，需准备数据集 + LCC 切片） | 360° 任意 | 园区倾斜摄影升级到 3DGS | 数据集大（>2GB），需预训练 |
| **A2 · OSGB 倾斜摄影** | three-osgb-loader 加载分块倾斜摄影 | 中（需后处理 → 3D Tiles / osgb-stream） | 360° 任意 | 传统测绘导出物 | 兼容性与依赖较多 |
| **A3 · 360 全景** | EquirectangularTexture / PhotoSphereViewer | 低（一张全景图即可） | 仅相机水平/俯仰旋转 | 当前截图视觉最接近 | 用户只能转视角，不能移近物体 |
| **A4 · 静态卫星大图** | 单张 4K JPG + 平面 fit | 极低（图片 + CSS） | 平移/缩放（Mapbox-like） | MVP 验证视觉布局 | 不算真 3D |

**建议**：先用 **A4 静态大图** 做 Phase 0 视觉验证（成本最低，能完整对齐截图所有面板布局），再升级到 **A3 360 全景**（已存在 web3D 的 SuperSplatViewer 类似实现），最后视项目投入决定是否升 **A1/A2**。

---

## 4. 五个落地 Phase

> 每个 Phase 都有明确验收节点（QA 风格），通过后进下一阶段。**没有验收 → 不写代码**。

### Phase 0 · 设计验收（**当前阶段**）
- **产物**：
  - 本文档 `outputs/park_overview_design.md` ✓
  - 视觉原型 `outputs/park_overview_prototype.html`（用截图实景占位，验证玻璃面板/布局/图表/红框热点的视觉贴合）
- **验收**：用户看原型 → 在以下三点给反馈 / 拍板
  1. 中央实景底图选型（A1/A2/A3/A4）
  2. 看板数据源（沿用现有 device-data vs 新增 dashboard 接口）
  3. 矩形热点扩展方案（扩展 ModelAnnotation vs 重起 RectOverlayLayer）

### Phase 1 · HUD 容器组件（独立、无依赖验证）
- 新增 `HudPanel` / `HudStack` / `HudChartCard` / `HudMetricCard` / `HudForecastCard`
- 写 Storybook 或独立测试页 `/_dev/hud-preview`，验证 5 张卡片在静态布局下的视觉/数据 mock
- **验收**：5 卡片在静态页面渲染、样式与截图一致、浏览器响应式 OK
- **风险**：backdrop-filter 在低端 GPU 性能掉帧 → 兜底降级 solid bg

### Phase 2 · 矩形热点 RectAnnotation
- 扩展 `ModelAnnotationTypes.ts` 增加 `rect` 类型
- `AnnotationLayer.tsx` 新增矩形分支：每帧 4 顶点投影 → 写 CSS box
- `RectAnnotationEditor.tsx` 编辑模式矩形拉框工具
- **验收**：
  - 类型检查 0 错
  - 单元测试 `AnnotationLayer.rict.test.tsx` 覆盖 4 顶点投影/遮挡/背面场景
  - vitest 完整套件无回归

### Phase 3 · 场景编排 ParkOverviewPage
- 新增 `src/pages/ParkOverview/ParkOverviewPage.tsx`：
  - 全屏 Base3DViewer（无侧栏/无 Header）
  - 左右 HudStack（3 张图卡 + 4 张数据卡）
  - 中央 AnnotationLayer 绑 5~10 个 RectAnnotation（G1/G2/D3/F1/F2）
  - 顶部 HudTopBar 水印 + 时间
- **验收**：
  - 路由 `/park/overview?park=default` 可访问
  - 调整窗口大小看板跟随
  - 点击红色矩形 → 弹出 HudPanel 内嵌详情（楼栋号、楼层、设备数等）
- **风险**：标注点击穿透到 3D canvas → 已由 AnnotationLayer 1.2.0 的 popup pointer-events 隔离，文档必须写明

### Phase 4 · 数据联调
- 决定走真实接口：
  - 方案 X · `useParkDashboard(parkId)` 一站式 hook，返回 `{parkInfo, traffic, weather, env, alarms, buildings[]}`，后端新建 `GET /api/v1/dashboard/park/{park_id}`
  - 方案 Y · 沿用现有 device-data，前端组装（多请求 + 合并渲染）
- **验收**：
  - 健康检查 + curl 真实数据
  - 字段缺失走 mock fallback（如天气/产业饼图未接就显 -- 占位）
  - 看板刷新无白屏/无 loading 时间 > 2s

### Phase 5 · QA 与文档
- 输出 `outputs/park_overview_qa_review.md`（沿用 8/21 official_template_qa_review 的 P0/P1/P2 框架）
- 文档归档到 `docs/03-设计文档/园区空间现实可视化大屏-落地设计-v1.0.md`

---

## 5. 待决策项（请用户拍板后开 Phase 1）

| # | 待决策 | 我的建议 |
|---|---|---|
| **A** | 中央实景底图 | **A4 静态大图起步 → A3 360 全景升级 → 视情况 A1 3DGS**（按工程量从小到大走） |
| **B** | 看板数据源 | **方案 X 一站式接口**（接口形状稳定，前端不需写装配逻辑） |
| **C** | 矩形热点实现 | **扩展 ModelAnnotation 类型**（复用遮挡/投影管线，避免组件爆炸） |

如果用户对 A/B/C 全部认可，**Phase 1 代码可立即开写**，预计 ~3 个工作日内完成 Phase 0~2，Phase 3~4 联调需 1 周。

---

## 6. 不做清单（避免扩张）

- ❌ 不重做 3D 渲染底座（Spark / Three.js 已是最新，不动）
- ❌ 不写天气粒子特效（截图 24℃ 是 UI 卡片，不是粒子；8/22 调研过 gsplat-weather.mjs 留给真正要做天气特效时再接）
- ❌ 不搞大屏模板设计器（看板图卡的"编辑端"沿用 dashboard-templates/ChartBlock，不重复造）
- ❌ 不做实时数据推流（暂走轮询 / fetch，WS 留着下迭代）
- ❌ 不动官网模板/OfficialTemplate 等已成熟模块（昨天刚改完，QA PASS）

---

## 7. 附录 · 已有底座能力清单（避免重复造轮子）

- `Base3DViewer.tsx` — 全屏 3D 容器，相机控制、Splat/Mesh/背景层管理
- `Spark/` — SparkRenderer + SplatMesh（World Labs, MIT）
- `annotations/AnnotationLayer.tsx` v1.2.0 — rAF DOM 投影、遮挡/背面/距离/缩放
- `annotations/AnnotationPin.tsx` + `AnnotationPopup.tsx` — 球形热点 + 弹窗
- `annotations/ModelAnnotationEditor.tsx` — 标注编辑入口，新增 rect 子类时复用
- `admin/modules/dashboard-templates/components/ChartBlock.tsx` — ECharts 图表块
- 风格基线：`pages/BookViewer/BookViewerPage.css` / `SAM3DCard.css` 已有 backdrop-filter 用例

