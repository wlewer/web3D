# DSH-EChart 动态数据看板设计 v1.0

> 命名说明：**DSH** = 动态数据看板（Dynamic data Dashboard / Screen），是本项目「可拖拽、可换肤、可接真实数据的可视化大屏」产品线的统一前缀；**EChart** 表明图表内核基于 Apache ECharts。  
> 本文档定义：如何把（1）买来的 154 套「HTML+CSS+JS 静态大屏模板」与（2）ECharts 官方示例库，统一资产化为编辑器里**可拖拽、可编辑、可数据联动**的插件，最终发布为带实时数据的动态看板。

---

## 0. 文档定位与范围

- **本文解决什么**：把"静态展示型模板/示例"变成"动态可编辑可接数据的看板资产"的完整逻辑设计。
- **本文不解决什么**：3D 模型/数字孪生大屏（已有 `spark`/`threepipe`/`iframe` 引擎体系，不在本范围）；后端业务系统建设。
- **设计底座**：全部建立在现有 `src/web-frontend/src/editor/` 零代码编辑器之上（`ComponentRegistry`、`EditorStore`、`ComponentNode`、`IComponentPlugin`、React DnD、CommandManager 撤销重做），**不另起炉灶**。

---

## 1. 一句话目标（先对齐认知）

> 用户在编辑器左侧模板库点一套「智慧园区总览」大屏（或拖一个 ECharts 官方图表）→ 画布生成完整大屏/图表 → 每个零件可单独选中、拖动、换样式 → 点某个图表在右侧面板绑定真实数据源（API / SQL / Excel / WebSocket）→ 保存发布 → 官网/后台菜单打开即显示**实时数据大屏**。

买来的 154 套模板**不是静态展示页**，而是被"翻译"成编辑器里的**模板插件资产**：可一键套用、可拆解拖拽、可换肤、可接真实数据。谁买的模板、谁的客户，都套同一个引擎，只是皮肤/版式/数据不同。

---

## 2. ECharts 官方示例库可用性评估（本版重点）

### 2.1 它是什么

`https://echarts.apache.org/examples/zh/index.html` 是 Apache ECharts **官方示例画廊（gallery）**，包含数百个示例，按图表类型分类（折线、柱状、饼、散点、地图、仪表盘、雷达、K 线、热力、树、关系图、桑基、漏斗、箱线、日历、主题河流、平行坐标、极坐标、象形柱、词云扩展等），以及通用组件（title、tooltip、legend、grid、dataZoom、visualMap、timeline 等）。

每个示例页面都**直接暴露完整的 `option` 配置源码**（JavaScript），可一键复制，例如：

```js
// 官方示例 line-simple 的源码（节选）
const option = {
  xAxis: { type: 'category', data: ['Mon','Tue','Wed','Thu','Fri','Sat','Sun'] },
  yAxis: { type: 'value' },
  series: [{ data: [150,230,224,218,135,147,260], type: 'line' }]
};
chart.setOption(option);
```

### 2.2 是否可用作我们的案例库 —— 结论：**完全可用**

理由：

1. **库授权清晰**：ECharts 本体为 **Apache License 2.0**，官方明确声明可免费用于商业产品（`"add intuitive, interactive, and highly customizable charts to your commercial products"`）。
2. **示例即配置**：示例的核心价值就是 `option` 这个纯 JSON/JS 配置对象。它本质是一份"视觉骨架 + 写死数据"，与我们第六章设计的 `optionTemplate` 形态天然一致——只需要把写死的数据部分抠掉、换成数据槽位即可。
3. **画廊的存在目的就是被借鉴/改编**：官方把示例源码直接展示并允许复制，就是供开发者学习、改编、落地到自己项目。我们将其"改编"为自有图表插件（而非原样分发），符合画廊使用惯例。
4. **零移植成本**：示例不依赖特殊环境，把 `option` 贴进我们的 `EChartWidget` 渲染器即可渲染。

### 2.3 合规与风险（落地前必读）

| 项 | 说明 | 我们的做法 |
|---|---|---|
| 库授权 | ECharts Apache-2.0，可商用 | 在产物/关于页保留 ECharts + Apache-2.0 版权声明 |
| 示例代码 | 官方鼓励复制学习，但非独立许可证文件 | 不"原样打包分发"示例文件；改编为自有 `optionTemplate`，去除官方注释/署名噪音 |
| 批量商用 | 把示例改编进 SaaS 卖给客户 | 保留 ECharts 许可证（依赖层面已满足），示例仅作"配置灵感来源" |
| 地图/地理数据 | 部分 map 示例需自备 GeoJSON | 地图类单独评估，GeoJSON 数据源走自有/授权数据 |

> 一句话：**ECharts 官方示例可以、也应该作为我们的「图表案例库」**。它不是"别人的代码"，而是业界的配置范本；我们做的是把这些 `option` 规范化成 `optionTemplate + fieldMapping`，注册成自己的图表插件。

### 2.4 案例库如何组织（落盘结构）

```
editor/charts-cases/                  # ECharts 官方示例改编后的案例库
├── line/                             # 按 chartType 分目录
│   ├── line-simple.case.json         # 原始 option 存档（留档）
│   ├── line-smooth.case.json
│   └── _template.line.json           # 改编后的 optionTemplate（去数据）
├── bar/
├── pie/
├── gauge/
├── map/                              # 需自备 GeoJSON，单独管理
└── index.json                        # 案例索引：id → chartType / 缩略图 / 来源示例 URL
```

每个 `.case.json` 至少包含：

```json
{
  "id": "line-simple",
  "chartType": "line",
  "sourceUrl": "https://echarts.apache.org/examples/zh/editor.html?c=line-simple",
  "optionTemplate": { "xAxis": {...}, "yAxis": {...}, "series": [{ "type": "line" }] },
  "suggestedMapping": { "xAxis": "category", "yAxis": "value" },
  "thumbnail": "/charts-cases/line/line-simple.png"
}
```

> 案例库 = **官方示例的"规范化快照"**。AI 助理可批量把画廊示例拉下来自动生成上述 `optionTemplate`，人工只审字段映射。

---

## 3. 总体逻辑架构（7 层，全部建在现有代码上）

```
┌──────────────────────────────────────────────────────────────┐
│ L7 发布/运行时层   PageSchema → 序列化 → showcase/官网/后台菜单  │
├──────────────────────────────────────────────────────────────┤
│ L6 主题/样式层    ThemeVars → CSS 变量注入画布根节点            │
├──────────────────────────────────────────────────────────────┤
│ L5 数据绑定层    DataSourceConfig → 后端数据代理 → 字段映射     │
├──────────────────────────────────────────────────────────────┤
│ L4 组件渲染层    EChartWidget / KpiCard / BorderPanel / MapBox  │
│                （renderer 读 props.dataSource + fieldMapping）  │
├──────────────────────────────────────────────────────────────┤
│ L3 编辑运行时层   ★现有★ EditorStore + 画布 + DnD + 撤销重做    │
├──────────────────────────────────────────────────────────────┤
│ L2 插件注册层    ★现有★ ComponentRegistry 注册 template/chart   │
│                + datasource 三类插件                           │
├──────────────────────────────────────────────────────────────┤
│ L1 模板/案例资产层  manifest.json + theme.json + layout.json    │
│                + charts-cases/（静态模板 + ECharts 示例翻译）   │
└──────────────────────────────────────────────────────────────┘
        ▲
        │  AI 助理（DeepSeek）读取静态模板/官方示例 → 自动产出 L1 资产初稿
```

关键判断：L2/L3 已有完整底座（`ComponentRegistry` 单例、`EditorStore.loadPage/addComponent/updateNodeProps`、React DnD、CommandManager）。只需在 L1/L4/L5/L6 做增量，并注册进 L2。

---

## 4. 模板资产化流水线（把静态模板"翻译"成可编辑资产）

买来的模板 = 「一坨 HTML + 写死 CSS + 写死 ECharts 数据」。必须经过一次资产化转换，产出标准目录：

```
editor/templates/smart-park-v1/
├── manifest.json          # 模板插件声明（id/name/category/thumbnail）
├── theme.json             # 视觉变量（颜色/字体/边框/动效），去硬编码
└── layout.json            # 默认页面 ComponentNode 树
```

### 资产化 5 个动作（落到真实字段）

1. **解包**：把 `index.html` 拆成结构 / 样式 / 脚本三部分。
2. **视觉变量化（CSS → theme.json）**：把写死的 `#0b1d3a`、`linear-gradient(...)`、`box-shadow(...)` 抽成变量。
   ```json
   { "primary": "#3b82f6",
     "bg": "radial-gradient(circle at 50% 0%, #0b1d3a, #020a18)",
     "panelBorder": "1px solid rgba(59,130,246,.4)",
     "glow": "0 0 18px rgba(59,130,246,.55)",
     "fontFamily": "Orbitron, sans-serif" }
   ```
   运行时注入画布根节点 CSS 变量（`--theme-primary` 等），组件 `styles` 写 `var(--theme-primary)` 即自动换肤。
3. **结构提取（HTML → layout.json）**：模板里 `<div class="left-top-panel">` 映射成真实 `ComponentNode` 树（`type` 用 `IComponentPlugin.id`）。
   ```json
   { "root": { "type": "page-root", "children": ["title","row"] },
     "title": { "type": "basic-ui.title-block", "props": { "text": "智慧园区总览" } },
     "row": { "type": "layout.row", "children": ["kpi1","chart1"] },
     "kpi1": { "type": "custom.kpi-card", "props": { "label": "今日访客", "dataSource": "ds_visitors" } },
     "chart1": { "type": "chart.echart-line", "props": { "optionTemplateId": "line-simple", "fieldMapping": {...}, "dataSource": "ds_trend" } } }
   ```
4. **图表反解（ECharts option 去数据化）**：见第六章（优先复用 `charts-cases/` 里已改编的 `optionTemplate`）。
5. **组件复用**：边框/标题/KPI/地图直接复用现有插件（`layout.container`、`basic-ui.*`）与新增 `custom.kpi-card`、`chart.echart-*`，只有"版式组合"是每套模板独有（存 `layout.json`）。

> 模板资产 = **一份版式树 + 一份皮肤 + 一组现成组件的组合**，体积小，可批量生产。

---

## 5. 要新增/扩展的数据模型（贴着真实类型）

### 5.1 扩展组件分类（`editor/types/plugin.ts` 的 `ComponentCategory`）

```ts
TEMPLATE: 'template',   // 一键套用的整套大屏
CHART: 'chart',         // ECharts 系列图表
DATA: 'data',           // 数据源插件
```

### 5.2 新增类型（`editor/types/datasource.ts`）

```ts
export interface DataSourceConfig {
  type: 'static' | 'api' | 'db' | 'websocket' | 'excel';
  url?: string;                 // api / websocket
  sql?: string;                 // db
  staticData?: unknown;         // static 直接写死 JSON（模板默认）
  refreshInterval?: number;     // 轮询秒数，0=只拉一次
  transform?: string;           // 可选：数据整形表达式
}

export interface FieldMapping {
  xAxis?: string;   // 如 "date"
  yAxis?: string;   // 如 "value"
  series?: string;  // 如 "category"
  name?: string;    // 如 "name"
}

export interface TemplateManifest {
  id: string; name: string; category: 'template';
  thumbnail: string; version: string;
  layout: string;   // 指向 layout.json
  theme: string;    // 指向 theme.json
  tags: string[];
}

export type ThemeVars = Record<string, string>;
```

### 5.3 数据存在哪（不破坏现有结构）

- `ComponentNode.props.dataSource` / `fieldMapping` / `optionTemplateId`：组件级数据绑定，放节点 `props`，兼容现有 `updateNodeProps`。
- `theme` 内容：存进 `PageSchema.metadata.extra.theme`，套模板时写入；运行时注入画布根 `<div style="--theme-primary:...">`。
- 整个 `PageSchema` + `nodes` 可 JSON 序列化，发布时直接落库（后端已有页面 schema 存储能力）。

---

## 6. ECharts 模板源码设计（核心）

买来的模板 / 官方示例里 ECharts 几乎都写死数据：

```js
// ❌ 原始写法（数据焊死）
const option = {
  xAxis: { type: 'category', data: ['Mon','Tue','Wed','Thu','Fri'] },
  series: [{ name: '访客', type: 'line', data: [120,200,150,80,70] }]
};
chart.setOption(option);
```

### 6.1 拆成「视觉骨架 + 数据槽位」

```ts
interface EChartWidgetProps {
  chartType: 'line' | 'bar' | 'pie' | 'gauge' | 'map';
  optionTemplateId: string;          // 指向 charts-cases/ 里的 optionTemplate（或内联 optionTemplate）
  optionTemplate?: Record<string, unknown>;  // 内联视觉骨架（去数据化）
  fieldMapping: FieldMapping;        // 数据槽位映射
  dataSource: DataSourceConfig;      // 真实数据源
  refreshInterval?: number;
}
```

`optionTemplate`（由官方示例/案例库改编，抠掉数据后剩下纯视觉）：

```json
{
  "xAxis": { "type": "category", "axisLabel": { "color": "var(--theme-text)" } },
  "series": [{ "name": "{{seriesName}}", "type": "line", "smooth": true,
               "areaStyle": { "color": "var(--theme-primary)" } }]
}
```

### 6.2 运行时合并（把真实数据填回槽位）

```ts
async function renderChart(el: HTMLElement, props: EChartWidgetProps) {
  const tpl = props.optionTemplate
    ?? loadCase(props.optionTemplateId).optionTemplate;     // 来自案例库
  const data = await resolveDataSource(props.dataSource);   // 拉真实数据
  const option = deepMerge(tpl, {
    xAxis: { data: data.map(d => d[props.fieldMapping.xAxis!]) },
    series: [{ data: data.map(d => d[props.fieldMapping.yAxis!]) }],
  });
  echarts.init(el).setOption(option);
}
```

**这就是"ECharts 模板源码"的设计答案**：
- 视觉（颜色/坐标轴/动画/平滑）存成 `optionTemplate`（JSON，可编辑、可换肤、可来自官方示例案例库）；
- 数据部分用 `fieldMapping` 声明"我这个轴接哪个字段"，用 `dataSource` 声明"数据从哪来"；
- 运行时 `deepMerge` 合并，同一套图表骨架接不同数据源就是不同看板。

文本类（KPI 数字牌、标题）支持数据表达式 `{{data.visitor_count}}`，由同一套 `resolveDataSource` 替换。

---

## 7. 模板插件机制（一键套用）

模板插件是实现了 `IComponentPlugin` 的特殊插件，其"渲染器"不是画一个组件，而是**一键生成整页**：

```ts
const SmartParkTemplatePlugin: IComponentPlugin = {
  id: 'template.smart-park-v1',
  name: '智慧园区总览',
  category: ComponentCategory.TEMPLATE,
  version: '1.0.0',
  thumbnail: '/templates/smart-park/preview.png',
  defaultConfig: {},
  renderer: TemplateApplier,    // 显示缩略图 + "套用"按钮
};
```

用户拖入 → 触发 `onApply`：

```ts
function applyTemplate(manifest: TemplateManifest) {
  const { schema, nodes } = buildFromLayout(manifest.layout, manifest.theme);
  useEditorStore.getState().loadPage(schema, nodes);  // ★复用现有 loadPage
  injectThemeVars(manifest.theme);                    // 注入 CSS 变量
}
```

`buildFromLayout` 把 `layout.json` 读成完整 `Record<string, ComponentNode>` 树（节点 ID 重生成），调用现有 `loadPage(schema, nodes)` 装入编辑器。之后每个子节点（KPI 牌、图表）都能用现有 DnD 单独拖、用右侧面板改 `props`。

> 模板 = 一个会"批量建节点"的插件，底层全是现有 `ComponentNode` / `loadPage` / `addComponent`。

---

## 8. 端到端数据流（套模板 → 真实数据大屏）

```
[编辑器] 用户点"套用 智慧园区模板"
   │  loadPage(schema, nodes) + injectThemeVars(theme)
   ▼
[画布] 渲染 ComponentNode 树（容器/标题/KPI/图表）
   │  图表节点 props.dataSource = { type:'api', url:'/api/metrics/trend' }
   ▼
[数据层] resolveDataSource() → 调后端 /api/v1/data-proxy
   │  ① 避免浏览器跨域（CORS）—— 由 FastAPI 代理
   │  ② db 类型在此执行 SQL（已有 SQLAlchemy async）
   ▼
[后端] 返回标准化 JSON [{date, value}, ...]
   ▼
[渲染] fieldMapping 把 JSON 填进 optionTemplate → echarts.setOption
   ▼
[发布] PageSchema 落库 → showcase/官网 打开即拉真实数据
```

后端需新增轻量**数据代理端点** `/api/v1/data-proxy`（FastAPI 已有骨架），负责转发 REST、执行 SQL、建 WebSocket 桥。这是打通"静态→真实数据"的唯一新增后端点，前端零跨域。

---

## 9. AI 助理 / "一切皆插件"怎么落地

"一切皆插件"对应：**模板、图表、数据源都是注册进 `ComponentRegistry` 的插件**，由统一注册表动态组装。

AI 助理（接 DeepSeek / 多厂商 AI）在 **L1 资产化**环节介入：
1. 用户把一套静态模板目录或一批官方示例 URL 丢给 AI；
2. AI 读 HTML/CSS/JS（或示例 `option`），**自动产出** `manifest.json` / `theme.json` / `layout.json` / `optionTemplate` 初稿；
3. 人工在编辑器审核修正（尤其字段映射）；
4. 注册为模板/图表插件。

剩下 153 套模板 + 数百官方示例 = AI 批量生成 70% 配置 + 人工 30% 审核。本项目已沉淀「多厂商 AI 生成 + AI 辅助设计」能力，此链路直接复用。

---

## 10. MVP 落地路线（先做什么）

| 步骤 | 内容 | 改动范围 | 产出 |
|---|---|---|---|
| 1 | 扩展 `ComponentCategory`（+template/chart/data），建 `types/datasource.ts` | 小改 | 类型基础 |
| 2 | 写 `EChartWidget` + `KpiCard` + `BorderPanel` + `TitleBlock` 渲染器 | 新增 | 组件库 |
| 3 | 建 `charts-cases/` 案例库：从官方画廊拉 10~20 个高频示例改编为 `optionTemplate` | 新增目录 | 图表案例库 |
| 4 | 写 `resolveDataSource` + 后端 `/api/v1/data-proxy` | 新增+小后端 | 数据打通 |
| 5 | 手动资产化 1 套模板（smart-park）→ manifest/theme/layout | 新增目录 | 第一个模板资产 |
| 6 | 注册 `template.smart-park-v1`，接 `loadPage` 跑通"一键套用" | 新增插件 | 编辑闭环 |
| 7 | 给该模板 1 图表 + 1 KPI 接真实 mock API，验证数据联动 | 配置 | 数据闭环 |
| 8 | AI 辅助批量资产化其余 153 套模板 + 扩充案例库 | 工具 | 资产库 |

**第一步绝不碰 154 套**，先拿 1 套 + 1 批官方示例把 L1→L7 全链路跑通，再规模化。

---

## 11. 风险与合规清单

- [ ] ECharts Apache-2.0 声明随产物保留（依赖层已满足）。
- [ ] 官方示例仅作"配置灵感"，改编为自有 `optionTemplate`，不原样分发示例文件。
- [ ] 地图类示例需自备/授权 GeoJSON，单独管理，不依赖官方未授权地理数据。
- [ ] 数据代理端点 `/api/v1/data-proxy` 必须加鉴权，防止被当作开放代理滥用（SQL 类尤其限制为只读 + 白名单）。
- [ ] `theme.json` 注入的 CSS 变量需做命名空间隔离，避免污染全局。

---

## 附录 A：与现有代码映射速查

| 本文概念 | 现有代码落点 |
|---|---|
| 组件节点 | `ComponentNode`（editor/types/page-schema.ts） |
| 插件接口 | `IComponentPlugin`（editor/types/plugin.ts） |
| 插件注册 | `ComponentRegistry.getInstance()`（editor/core/ComponentRegistry.ts） |
| 页面树/加载 | `EditorStore.loadPage / addComponent / updateNodeProps`（editor/store/editorStore.ts） |
| 拖拽/撤销 | React DnD + `CommandManager`（editor/core） |
| 组件目录 | `editor/plugins/{layout,basic,threed,marketing}/` |
| 数据代理 | 新增 `/api/v1/data-proxy`（backend FastAPI） |
| 案例库 | 新增 `editor/charts-cases/` |
| 模板资产 | 新增 `editor/templates/` |
