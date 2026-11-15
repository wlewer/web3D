# 园区 3DGS 数字孪生看板 · 插件化架构设计 v2

> **本次目标**：在上一轮 SISPARK 视觉设计基础上，落地一套**真实可运行**的「3D 高斯渲染模型 + 动态标注编辑 + 数据驱动看板」系统。
> 用户硬性要求：**「做就做大，容易扩展、组件化、插件化」**，**「针对 3D 模型动态调控看板数据对应」**。
>
> **本文先回答 3 个关键问题**（根因 / 关联 / 怎么做大），再给可落地的插件化架构与 Phase 计划。
> **纪律**：本文是设计阶段产物，不含业务代码改动。架构走向需用户拍板后再进 Phase 1。

---

## 0. 一句话结论

> **不要**在 `annotation-editor`（iframe + viewer26 的 `postMessage` 架构）上修补，因为它的标注渲染管线是**不可控的技术债**；
> **要单独做**一套以 **`Base3DViewer`（Spark + Three.js，MIT，自研可控）+ `AnnotationLayer` 1.2.0（DOM overlay，我们自己的 rAF 投影管线）+ `ComponentRegistry`（现成插件底座）** 为核心的新框架，把 annotation-editor 的**编辑器 UI 资产**（属性面板/撤销重做/导入导出）作为插件**复用**，把后台 `dashboard-templates` 的**静态模板库**升级为**可绑数据的看板插件源**。

---

## 1. 现状根因分析：annotation-editor 为什么「一直没达到效果」

通过读源码 + 全仓 grep，定位到 3 个致命点（均有代码/文档实证）：

### 1.1 架构本身是脆弱的「父页面 + iframe 引擎」双进程
`AnnotationEditorPage.tsx`（22643 tokens 的工业级编辑器）把 3D 渲染和标注都丢给一个 `iframe.ann-v2-viewer`（即 `/app/supersplat-viewer26/index.html` = SuperSplat 官网查看器），通过 `postMessage` 把标注全量下发：

```ts
// AnnotationEditorPage.tsx:532 —— 依赖引擎实现接收端
postToEngine({ type: 'annotation:sync', annotations: list });
postToEngine({ type: 'pick', once: true });       // 回传 pick:result 世界坐标
```

### 1.2 致命点 ①：引擎 `syncFromData` 只支持「基础 Pin」
技术文档 `docs/03-技术文档/标注器技术落地方案-借鉴threejs-editor.md:220` 明确写：
> **引擎侧待补**：`annotations.ts` 的 `syncFromData`/`_build` 目前只读 `position/title/text`

即：**即便标注下发成功，引擎也只渲染最基础的 Pin 点，不渲染矩形区域（G1/G2 红框）、不渲染数据绑定、不渲染扩展属性**。这直接导致「达不到效果」——我们想要的楼栋矩形热点 + 看板数据联动，在现有引擎管线里根本没实现。

### 1.3 致命点 ②：动态嵌入未闭环
同一文档第 70 行：
> **动态嵌入未闭环**：gallery/showcase 用的是同一引擎，但加载模型时**没有下发 `annotation:sync`**，标注只在编辑器里可见、展示页不显示。

即：标注被锁死在编辑器 iframe 内，无法浮现到任何展示页 → **「数据标注 + 看板」这类需要「标注浮在模型上、点击看板联动」的体验不可能成立**。

### 1.4 致命点 ③：协议分散在 fork 的 dist 里，维护成本高
`annotation:sync` 接收端实际在 `backend/static/supersplat-sog/index.js:90353`（fork 的编译产物），不在我们可控的 src 里。加上 URL 参数格式脆弱（`StreamModelCard.tsx:156` 注释：`?content=` vs `url=` 引擎不识别），整条链路是**高维护成本、低可控性的技术债**。

> ⚠️ **【重要】**：annotation-editor 不是「功能缺失」，而是**架构选错了渲染底座**。补它 = 在 fork dist 里加 `syncFromData` 的矩形/数据绑定分支 + 维护跨 iframe 协议，**投入产出比极差，且越补越绑死**。

---

## 2. 系统关联分析：dashboard-templates 后台看板 与 3D 标注「目前完全不互通」

读 `admin/modules/dashboard-templates/dashboardTemplates.ts`：

```ts
export interface DashboardTemplate {
  id: string;     // 模板唯一 id
  folder: string; // 静态目录名
  name: string;   // 展示名
  poster: string; // 海报图
  category: string;
  description: string;
}
```

**关键事实**：
- 后台 `dashboard-templates` 是一批**静态 HTML 大屏模板库**（从 BI-ECharts 100 套拷贝至 `backend/static/dashboard-templates/`），每个是**自包含、自带写死/假数据的 ECharts 页面**。
- `DashboardTemplate` 接口**只有元信息（id/folder/name/poster），没有任何数据绑定 schema**。
- 它和 3D 标注编辑器是**两条平行线**：一个选「静态大屏 HTML」，一个在 3DGS 模型上打 Pin，**彼此之间没有数据流桥梁**。

> ⚠️ **【重要】**：用户问「整个设计是否有关联」——**答案是目前几乎没关联**。要把它们打通，必须新建一层「**数据绑定契约**」：让 3D 标注能引用一个数据源，而数据源由后台配置（可以复用 dashboard-templates 的模板作为看板渲染载体，但要把「写死数据」改成「绑定接口」）。

---

## 3. ⭐ 架构决策：单独做 vs 在 annotation-editor 基础上做

| 维度 | 方案 A：在 annotation-editor 基础上修 | 方案 B：单独做新框架（**建议**） |
|---|---|---|
| 渲染底座 | 依赖 viewer26 iframe + fork dist 的 `annotation:sync` | `Base3DViewer`（Spark + Three.js，自研可控） |
| 标注管线 | 引擎 `syncFromData` 只支持基础 Pin，需改 fork dist | `AnnotationLayer` 1.2.0（DOM overlay，rAF 投影 + 遮挡降频，我们自己的代码） |
| 矩形热点 / 数据绑定 | 要在 fork dist 里加分支，不可控 | 在我们的 `AnnotationLayer` 里加 `RectAnnotation` 分支（复用投影/遮挡管线） |
| 插件化 | 无（硬代码） | 复用现成 `ComponentRegistry`（已支持 IComponentPlugin + 分类 + 版本 + 依赖） |
| 维护成本 | 高（跨 iframe 协议 + fork 维护） | 低（全部在 src 内，可 tsc/vitest 验证） |
| 扩展性 | 差 | 强（插件注册即扩展） |
| 复用 annotation-editor 资产 | 全部复用（但绑在错底座上） | **选择器/属性面板/撤销重做/导入导出 UI 资产可抽取为插件复用** |

**结论**：**选方案 B**。但 annotation-editor 不是浪费——它的**编辑器交互资产**（三栏布局、属性面板、撤销重做栈、JSON 导入导出、工具设置面板）是高质量代码，应**抽取为 `editor/` 下的可复用插件/组件**，喂给新框架。

---

## 4. ⭐ 插件化 / 组件化架构设计（核心：做就做大）

### 4.1 五层架构

```
┌─────────────────────────────────────────────────────────────┐
│ L5  应用层 (App / 页面编排)                                    │
│   ParkOverviewPage · AnnotationEditorPage(v2) · ShowcasePage  │
│   职责：组装插件、挂载布局、连接数据源                          │
├─────────────────────────────────────────────────────────────┤
│ L4  看板层 (HudPanel 插件族)  ← 复用 dashboard-templates 模板  │
│   HudChartCard · HudMetricCard · HudForecastCard · HudAlarm… │
│   每个 = 一个 IComponentPlugin，注册到 ComponentRegistry       │
├─────────────────────────────────────────────────────────────┤
│ L3  数据绑定层 (AnnotationDataBinding)  ★新增核心★            │
│   标注 ↔ 数据源 映射协议：每个标注绑定一个数据源 + 字段映射    │
│   点击标注 → 触发看板刷新该实体实时数据                       │
├─────────────────────────────────────────────────────────────┤
│ L2  标注层 (AnnotationLayer 1.2.0 + 插件化类型)               │
│   pin(已有) · text · measure · shape · ★rect(新增)★           │
│   每种类型 = 一个 IAnnotationPlugin，注册到 AnnotationRegistry │
├─────────────────────────────────────────────────────────────┤
│ L1  渲染底座 (Base3DViewer · Spark + Three.js · MIT)          │
│   加载 3DGS(SPZ/PLY) · 相机控制 · onGetViewer 句柄            │
└─────────────────────────────────────────────────────────────┘
        ↑ 全部通过 EventBus 解耦（已存在 src/editor/core/EventBus）
```

### 4.2 插件机制（直接复用现有 `ComponentRegistry`）

项目已有 `src/editor/core/ComponentRegistry.ts`（升级版插件注册表，支持 `IComponentPlugin` + 分类 + 版本冲突检测 + 依赖加载）+ `EventBus.ts`。**不要再造轮子**，直接复用：

```ts
// 注册一个「楼栋矩形热点」标注类型插件
registry.register({
  pluginId: 'annotation.rect-building',
  category: 'annotation',
  version: '1.0.0',
  dependencies: ['base3d.viewer'],
  mount(ctx) { /* 注入 RectAnnotation 渲染分支 + 编辑器工具 */ },
});

// 注册一个「环境实时监测」看板卡片插件
registry.register({
  pluginId: 'hud.env-monitor',
  category: 'hud',
  version: '1.0.0',
  dependencies: ['hud.panel'],
  mount(ctx) { /* 渲染 HudPanel + 拉取 env 数据 */ },
});
```

**三大插件族**（对应「做大、易扩展」）：
1. **标注类型插件**（`category: 'annotation'`）：pin / text / measure / shape / **rect**（楼栋红框）/ 未来可加 heatmap、flow 等
2. **看板卡片插件**（`category: 'hud'`）：chart / metric / forecast / alarm / list —— 每个对应 dashboard-templates 里的一类大屏模块
3. **数据源插件**（`category: 'datasource'`）：static / mock / rest / websocket —— 解耦「数据从哪来」

### 4.3 ⭐ 数据驱动标注协议（回答「针对 3D 模型动态调控看板数据对应」）

这是本系统的灵魂。扩展 `ModelAnnotation` 类型，给每个标注加一个 `binding` 字段：

```ts
interface ModelAnnotation {
  id: string;
  position: [number, number, number];   // 3DGS 模型世界坐标（吸附在 splat 上）
  // …现有属性…
  /** ★ 数据绑定：该标注关联的实时数据源 */
  binding?: {
    source: 'rest' | 'ws' | 'mock';     // 数据源类型（对应 datasource 插件）
    endpoint: string;                    // 如 /api/v1/dashboard/park/{park}/buildings/{id}
    /** 字段映射：把接口返回字段映射到看板卡片的 slot */
    fields: Record<string, string>;     // { 'temp': 'env.temperature', 'alarm': 'alarms.count' }
    /** 点击该标注时，哪些看板卡片要刷新（card pluginId 列表） */
    refreshCards: string[];
  };
}
```

**交互闭环**（用户要的「动态调控看板数据对应」）：
1. 用户在 3DGS 模型上点楼栋 G1 → 放置 `rect` 标注
2. 在属性面板里选「绑定数据源」→ 选 `buildings/{id}` + 映射字段 + 要刷新的看板卡片
3. 保存 → 标注持久化到模型 `metadata_json.annotations`（后端已支持 `PUT /api/v1/models/{id}`）
4. 运行时点击 G1 → `AnnotationLayer` 发出 `annotation:click` 事件 → EventBus → 对应看板卡片拉取实时数据刷新

> ⚠️ **【重要】**：这套协议**完全在我们的 src 内可控**（AnnotationLayer 1.2.0 已有 rAF 投影 + 点击回调 `onSelect`），不需要碰 fork dist，不像 annotation-editor 那样被 `syncFromData` 卡死。

---

## 5. 与后台 dashboard-templates 的打通方案

不重写后台，而是**双向利用**：

| 方向 | 做法 |
|---|---|
| **看板渲染载体** | dashboard-templates 的静态 HTML 大屏（`026 设备环境监测平台` / `034 晋城高速` 等）可作为 HudPanel 插件的**视觉参考 / 初始 HTML 骨架**，但把写死数据改为「读 `binding.fields` 映射」 |
| **后台配置入口** | 在 `admin/dashboard-templates` 增加「绑定配置」Tab：给模板/卡片配置数据源 + 字段映射，存进模板 meta（复用现有 JSONB 存储，无需新表） |
| **模板→插件** | 每个 dashboard-templates 模板可「导出为 HudCard 插件」：把 index.html 里的 ECharts option 抽成 `IComponentPlugin.mount` 的渲染逻辑 |
| **数据接口** | 新增 `GET /api/v1/dashboard/park/{park_id}`（一站式：parkInfo/traffic/weather/env/alarms/buildings[]），前端 datasource 插件调用 |

> 这样后台「选模板」和前端「3D 标注看板」就从平行线变成**同一套数据契约的两端**：后台配模板 + 绑数据源，前端 3D 标注引用数据源。

---

## 6. 落地 Phase + 验收（沿用 8/20~8/22 的「先看设计→确认→写代码→真实验证」纪律）

### Phase 0 · 架构拍板（当前）
- ✅ 本文档 + 架构图
- **待拍板**：① 选方案 B（单独做）② 中央实景 = 3DGS（用户已定）③ 后台打通范围

### Phase 1 · 渲染底座 + 矩形热点（先打通「3DGS + 红框」）
- `AnnotationLayer` 1.2.0 新增 `rect` 类型（4 顶点世界投影 → CSS box，复用遮挡/缩放管线）
- `Base3DViewer` 加载一个示例 3DGS 模型 + 2~3 个 rect 标注（G1/G2/D3）
- **验收**：tsc 0 错 + vitest `AnnotationLayer.rect.test.tsx` 通过 + 真实 3DGS 模型上红框随相机正确投影/遮挡

### Phase 2 · 数据绑定层（核心闭环）
- 实现 `AnnotationDataBinding` + `datasource` 插件（mock → rest）
- 属性面板加「绑定数据源」配置 UI（复用 annotation-editor 的属性面板资产）
- **验收**：点击 G1 → 看板卡片拉取 mock 数据刷新；字段映射错误有兜底

### Phase 3 · 看板插件族 + 后台关联
- `HudPanel` / `HudChartCard` / `HudMetricCard` / `HudForecastCard` 注册为插件
- `admin/dashboard-templates` 增加「绑定配置」Tab（存 JSONB）
- **验收**：后台配一个模板 + 数据源 → 前端 3D 标注引用 → 看板显示真实数据

### Phase 4 · 编辑器资产抽取（做就做大）
- 把 annotation-editor 的三栏布局 / 撤销重做 / JSON 导入导出 **抽取为 `editor/` 可复用组件/插件**，喂给新框架
- **验收**：新编辑器页面能编辑 3DGS 标注 + 数据绑定 + 保存回模型 meta

### Phase 5 · QA + 文档归档
- 输出 `outputs/park_overview_qa_review.md`（沿用 8/21 的 P0/P1/P2 框架）
- 归档 `docs/03-设计文档/园区3DGS数字孪生看板-插件化架构-v1.0.md`

---

## 7. 待用户拍板决策

| # | 决策项 | 我的建议 |
|---|---|---|
| **①** | 架构走向：单独做(B) vs 在 annotation-editor 基础上修(A) | **B（单独做新框架）**，复用其编辑器 UI 资产 |
| **②** | 中央实景底图 | **3DGS 模型**（用户已明确「核心就是 3D 高斯渲染模型」） |
| **③** | 后台 dashboard-templates 打通范围 | **Phase 3 增加「绑定配置」Tab**（轻量，不重写后台） |
| **④** | 数据接口 | **新增 `GET /api/v1/dashboard/park/{park_id}` 一站式接口** |
| **⑤** | 是否现在进 Phase 1 | 需 ①②③ 确认后开写 |

---

## 8. 不做清单（避免扩张 / 重复造轮子）

- ❌ **不**改 viewer26 / supersplat-sog 的 fork dist（技术债，绕开）
- ❌ **不**重写 dashboard-templates 后台（只加「绑定配置」Tab）
- ❌ **不**在 annotation-editor 上打补丁（它的价值是编辑器资产，不是底座）
- ❌ **不**做天气粒子特效（24℃ 是 UI 卡片；真要做天气留到 `gsplat-weather.mjs` 接入，见 8/22 调研）
- ❌ **不**造新插件系统（直接复用 `src/editor/core/ComponentRegistry` + `EventBus`）

---

## 9. 附录 · 已有底座能力清单（避免重复造）

| 能力 | 位置 | 用途 |
|---|---|---|
| 3DGS 渲染底座 | `components/3d/Base3DViewer.tsx` + `Spark/` | L1 渲染 |
| 标注 overlay（DOM 投影） | `components/3d/annotations/AnnotationLayer.tsx` v1.2.0 | L2，rAF 投影 + 遮挡降频 5 帧 + 自然缩放 |
| 插件注册表 | `editor/core/ComponentRegistry.ts` | 插件化底座（IComponentPlugin + 分类 + 版本 + 依赖） |
| 事件总线 | `editor/core/EventBus.ts` | 层间解耦 |
| 编辑器 UI 资产 | `pages/Annotation/AnnotationEditorPage.tsx` | 属性面板/撤销重做/导入导出（抽取复用） |
| 看板图块 | `admin/modules/dashboard-templates/components/ChartBlock.tsx` | ECharts 渲染参考 |
| 静态大屏模板库 | `admin/modules/dashboard-templates/` + `backend/static/dashboard-templates/` | 看板视觉参考 + 后台配置入口 |
| 模型 meta 存储 | `PUT /api/v1/models/{id}`（`metadata_json.annotations`） | 标注持久化（已验证可用） |
