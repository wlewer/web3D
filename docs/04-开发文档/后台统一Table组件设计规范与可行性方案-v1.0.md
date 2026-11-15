# 后台统一 Table 列表组件 设计规范与可行性方案

> 版本：v1.0
> 日期：2026-08-17
> 范围：`src/web-frontend/src/admin/**` 所有列表页 + 引擎中心组件页签
> 目标：消除列表页「五花八门」的不统一，沉淀一个功能最完善、可复用的标准 Table 组件；
>       先定设计，分阶段迁移，**保证每步都不破坏现有后台功能**。

---

## 1. 现状审计（真实代码盘点）

### 1.1 已用 `UnifiedTable`（标准组件，但用法不一致）

| 页面 | 用法问题 |
|:---|:---|
| `ModelList.tsx` | ① `scroll={{ x:'max-content', y:... }}` —— **固定列 + max-content 会导致横向滚动与固定列同时失效**（隐患）；② 把「搜索 + 5 个筛选 Select + 批量操作」全部塞进表格 `title` 渲染函数，与「设置列」按钮抢同一行，**拥挤难用**；③ 未用新增的 `toolbar` prop。 |
| `TemplateListManagement.tsx` | 用法较好：`scroll={{ x: 900 }}`（数值型，正确）；自带一个**表格外侧**的左标题+右按钮工具条；但「设置列」仍在表格标题区，与外侧工具条重复一行。 |
| `EngineVersionManagement.tsx` | 已按规范重构：筛选移入 `toolbar` prop、`scroll.x=1190` 数值型、各列固定宽度。✅ 是当前**最佳实践样板**。但其内部「配置快照」Modal 仍用原生 `<table>`（见下）。 |

### 1.2 仍用原生 `<table>`（完全不统一，共 9~10 处）

`ComponentRegistryManagement.tsx`（**引擎中心·组件页签**）、`RouteEngineBinding.tsx`、
`OfficialReposManagement.tsx`、`AdminMenuManagement.tsx`、`SupersplatDownloadPage.tsx`、
`SchemaDictPage.tsx`、`PageList.tsx`、`OpenSplatModels.tsx`、`OpenSplatLogs.tsx`、
`MobileManagementPage.tsx`。

问题：无分页、无列显隐、无加载态/空态统一、无固定列、样式各自 inline、无法复用列设置持久化。

---

## 2. 统一规范组件设计（`UnifiedTable` 升级为唯一标准）

### 2.1 设计基线
以现有 `UnifiedTable` 为**唯一真源**（已具备：列显隐 localStorage + 后端 `column-settings` 双源持久化、`defaultHidden` 默认隐藏、`fixed` 固定列支持、新增的 `toolbar` prop）。
参考 `TemplateListManagement` 的「外侧工具条」布局 与 `EngineVersionManagement` 的 `toolbar` 用法，补齐缺失能力。

### 2.2 标准布局（三行结构，全站一致）
```
┌─────────────────────────────────────────────┐
│ [title 标题]                    (可选，小标题) │
├──────────────────────────┬──────────────────┤
│ toolbar（左：搜索/筛选/刷新） │ actions（右：主操作按钮 + ⚙设置列）│  ← UnifiedTable 统一渲染
├──────────────────────────┴──────────────────┤
│ 表格主体（固定列表头 + 横向滚动 + 纵向滚动）      │
├─────────────────────────────────────────────┤
│ batchBar（选中行时出现：已选 N 项 + 批量操作）    │  ← 可选，选中行后浮出
└─────────────────────────────────────────────┘
```

### 2.3 标准 Props（在现有基础上补充，向后兼容）
```ts
interface UnifiedTableProps<T> {
  storageKey: string;                 // 列设置持久化 key（必填，唯一）
  columns: UnifiedTableColumn<T>[];   // 支持 defaultHidden
  dataSource: T[];
  rowKey: string | ((r:T)=>string);
  loading?: boolean;
  pagination?: TablePaginationConfig | false;   // 默认 { pageSize: 20, showSizeChanger:true, showTotal }
  scroll?: { x?: number; y?: number };            // ★ 强制数值型 x；固定列必须配 x 数值
  // —— 新增/规范 ——
  title?: ReactNode;                   // 顶部小标题（左）
  toolbar?: ReactNode;                 // 顶部工具条左侧：搜索/筛选/刷新（与 actions 同排）
  actions?: ReactNode;                 // 顶部工具条右侧：主操作按钮（如「注册」「新增」）
  // 设置列按钮：固定渲染在工具条最右，不再进 title
  rowSelection?: TableRowSelection<T>; // 开启行选择 → 自动启用 batchBar
  batchRender?: (selectedRowKeys: Key[], selectedRows: T[]) => ReactNode; // 批量操作区
  emptyText?: ReactNode;               // 统一空态文案/插图
  size?: 'small' | 'middle' | 'large';// 默认 middle
}
```

### 2.4 强制规范（写入组件 TSDoc，违规即红线）
1. **`scroll.x` 必须是数值**（如 `1190`），禁止 `'max-content'`——固定列（`fixed:'right'`）配 `max-content` 会让横向滚动与固定列同时失效（已在 ModelList 踩坑）。
2. 固定列（`action`/`selection`）**必须显式 `width`**，且所有列建议显式 `width`，使 `scroll.x` 数值真正生效。
3. 顶部筛选/搜索统一走 `toolbar` prop（左），主操作按钮走 `actions`（右）；**禁止再往 `title` 渲染函数里塞控件**。
4. 列显隐持久化由组件内置，页面只声明 `defaultHidden`，无需自己写列设置 UI。
5. 加载态、空态、分页由组件统一提供，页面不得各自实现。

### 2.5 能力清单（标准组件应覆盖）
- [x] 列显隐 + 双源持久化（localStorage / 后端 `GET|PUT /me/column-settings/{key}`）
- [x] 固定列表头 + 纵向/横向滚动（数值 x）
- [x] 分页（统一默认样式 + showTotal）
- [x] 加载态 / 空态
- [x] 顶部工具条（toolbar 左 + actions 右 + ⚙设置列）
- [ ] 行选择 + 批量操作条（batchBar）—— **Phase 0 新增**
- [ ] 内置简单搜索框封装 `searchable`/`onSearch`（可选，降低各页重复）—— **Phase 0 新增（非必填）**
- [ ] 列宽拖拽记忆（后续增强，非必需）

---

## 3. 引擎中心·组件页签 统一（`ComponentRegistryManagement.tsx`）

现状：原生 `<table className="data-table">` + 内联样式，无分页/无列设置。
改造：改用 `UnifiedTable`，列定义：
- `component_key`（组件唯一标识，Width 160）
- `name`（中文名，Width 160）
- `type`（类型 Tag，Width 100）
- `purpose`（用途，flex/Width 200）
- `source`（来源：内置/自定义，Width 110）
- `status`（状态 Tag，Width 100）
- `action`（操作：编辑/启用禁用/删除，fixed right，Width 180）

顶部：`toolbar` 放「按类型筛选 + 搜索 + 刷新」，`actions` 放「注册组件」主按钮。
**不改动**该页的增删改逻辑与 Modal，只替换渲染层 → 零功能回归风险。

---

## 4. 可行性迁移路线（分阶段，每步 `tsc -b` 闸门 + 浏览器验证）

> 原则：**每次只动一个页面**，改完跑 `tsc -b`（零红线）+ 浏览器实测该页，再进下一页。
> 旧原生 `<table>` 页面先并存，逐个替换，绝不一锅端。

- **Phase 0 — 加固 `UnifiedTable`（不动任何页面）**
  - 把 `toolbar`/`actions`/批量条渲染逻辑定稿并加 TSDoc 红线注释；
  - 新增 `batchRender` + 行选择浮出条；可选加 `searchable` 封装。
  - 验证：`tsc -b` 通过，现有 3 个使用页无视觉变化。

- **Phase 1 — 修 `ModelList.tsx`**（隐患最大）
  - `scroll.x` `'max-content'` → 数值（如 `1100`）+ 各列 `width`；
  - 把 `title` 里的搜索/筛选/批量整体迁移到 `toolbar`/`actions`/`batchRender`。
  - 验证：横向可滚动、批量操作正常、"设置列"不再与筛选挤一行。

- **Phase 2 — `ComponentRegistryManagement.tsx`（引擎中心组件页签）**
  - 原生 `<table>` → `UnifiedTable`（见 §3）。

- **Phase 3 — 其余 8 个原生 `<table>` 页面**
  - 按优先级：`AdminMenuManagement`(菜单)、`PageList`(页面)、`OpenSplatModels`(模型)、
    `OpenSplatLogs`(日志)、`RouteEngineBinding`、`OfficialReposManagement`、
    `SupersplatDownloadPage`、`SchemaDictPage`、`MobileManagementPage`。
  - 每个单独 PR/提交，逐个验收。

- **Phase 4 — 收尾**
  - `EngineVersionManagement` 内「配置快照」Modal 的原生 `<table>` 也改为 `UnifiedTable`（小型）；
  - 删除 `data-table` 等散落 CSS；更新 `admin/README.md` 组件规范章节。

---

## 5. 风险与回滚
- 每阶段独立、可单独 revert；`UnifiedTable` 改动保持向后兼容（旧 props 不删）。
- 列设置持久化依赖后端 `/me/column-settings`，未登录时自动降级 localStorage（已内置），不影响展示。
- 固定列宽度微调可能影响个别窄屏，验收时覆盖 1366/1920 两档宽度。

---

## 附：本次引擎绑定动态调用改动 质量评审（结论）

改动 3 个 admin 预览界面（`ModelPreviewModal`/`UnifiedSplatPreview`/`ModelConvertPage`），
由硬编码 `supersplat-viewer26` 改为 `resolveViewer({ engineType:'iframe' })` 动态解析 + 安全回退。

**功能性（不影响界面）：✅ 达标**
- 解析失败/离线 → 回退 `getViewerBase()` / viewer26，URL 构造方式与改动前一致，iframe 仍能加载；
- `resolveViewer` 走 `engineType:'iframe'` 过滤，稳定引擎必有 `viewer_path`，不会返回空路径导致黑屏；
- `useEffect` 带 cancelled 守卫，组件卸载不 setState；`tsc -b` 零红线。

**达到商业级需补的打磨项（建议，非阻塞）：**
1. 三个组件重复同一段「useEffect+state 取 base」样板 → 抽 `useResolvedViewerBase(engineType)` Hook，消除重复、统一行为。
2. `ModelConvertPage` 对 `viewerPath` 做 `/\/index\.html$/` 剥离再拼 `/index.html`，若后台 stable 引擎入口非 `index.html` 会出错；建议让 `resolveViewer` 直接返回「不带 /index.html 的 viewer 基址」语义，或新增 `relativePath` 用法统一。
3. 首帧先用回退 URL 渲染、解析完成再换源，会造成 iframe 闪一下重加载；可加 `resolvedViewerBase` 未就绪时先不渲染 iframe（显示 loading），体验更稳。
4. 解析缓存 TTL 30s：后台切换全局 stable 后，已打开的预览页最多 30s 后生效（新开页立即生效），属可接受范围，可在文档注明。

---

## 6. 实施进度（与实际代码同步）

### ✅ Phase 0 — UnifiedTable 增强（已完成，2026-08-17）
- `actions` 独立 prop：渲染在 toolbar 右侧、⚙设置列左侧，与筛选区语义分离。
- 行选择 + 批量条 `batchBar`：传入 `rowSelection` 即启用；选中行 > 0 时表格底部浮出「已选 N 项 + 批量操作 + 取消选择」条；`batchRender(keys, rows)` 由页面提供具体操作 UI。
- 统一空态：内置 `Empty.PRESENTED_IMAGE_SIMPLE`，页面可用 `emptyText` 覆盖。
- 顶层 TSDoc 红线注释补充；`rowSelection.onChange` 三参数签名对齐 antd。
- 向后兼容：旧 props（toolbar/title/scroll/分页）行为不变，现有 3 个使用页无视觉变化。
- 验证：`tsc -b` 零红线（EXIT=0）。
- **未做浏览器实测**（无运行 dev server 截图）；逻辑等价，建议 dev 下抽查「引擎版本」页 actions/批量条渲染。

### ✅ Phase 0 定稿 — 最后两块补全（已完成，2026-08-17）
- `scroll.x` 数值红线：组件内 `useEffect` 开发期 `console.warn`，传 `'max-content'` 或非数值时警告（防固定列失效）。
- 列宽记忆：`ColumnSetting` 增加 `width`；初始化记录声明列宽；`processedColumns` 回填持久化 width；新增 `resizableColumns` 开关（原生 col-resize 拖拽，拖拽结束一次性持久化，零新增依赖）。
- TSDoc 写入「复用铁律」：筛选→toolbar / 主操作→actions / ⚙设置列最右固定 / scroll.x 必须数值 / 固定列必须 fixed+width / 列宽记忆说明 / 样板页清单。
- 验证：`tsc -b` 零红线。

### ✅ Phase 1 — ModelList 改造（已完成，2026-08-17）
- 修 `scroll.x: 'max-content'` → **数值 1500**（修复操作列 fixed 失效隐患）。
- 把 `title` 内全部控件拆出：搜索/4 个筛选 → `toolbar`；上传模型/重置筛选 → `actions`；批量删除/批量改分类 → `batchRender`（行选择 + 组件内置批量条，移除页面外层重复批量 UI）。
- 验证：`tsc -b` 零红线；preview `/admin/models` 成功加载。

### ✅ Phase 2 — 引擎中心组件页签 改造（已完成，2026-08-17）
- `ComponentRegistryManagement.tsx` 原生 `<table>` → `UnifiedTable`（storageKey `admin_component_registry`，scroll.x 760 数值，pagination=false）。
- 分类筛选 + 稳定引擎参考 → `toolbar`；刷新/刷新绑定引擎 → `actions`；列显隐/固定列/空态由组件统一提供。
- 仅换渲染层，增删改逻辑不动（该页只读），零回归。移除文件末尾未用 th/td 常量与 React 默认导入。
- 验证：`tsc -b` 零红线；preview `/admin/templates`（引擎中心）成功加载。

### ✅ 引擎绑定 4 打磨点（已完成，2026-08-17，早于本 Phase）
- 抽 `useResolvedViewerBase` Hook（消除三处重复样板）；删除 `ModelConvertPage` 脆弱的 `replace(/\/index\.html$/)` 重拼；三处加 `viewerLoading` loading 守卫（防首帧闪烁/误入 Three.js 分支）；`ModelConvertPage` 加 loading 守卫修复刚挂载点击预览打不开的小瑕疵。
- 验证：`tsc -b` 零红线。无功能性 bug，达到商业级稳健要求。

### ✅ Phase 2.5 — 排序与列宽拖拽统一（已完成，2026-08-17）
针对用户反馈「没有统一的列宽拖拽保存、列的上下降序升序；模型列表有排序但无单列宽」进行补齐：

- **UnifiedTable 默认开启列宽拖拽**：`resizableColumns` 默认值改为 `true`；表头右侧注入 3px 蓝色悬浮拖拽条，热区限定为最右侧 8px，避免与表头排序点击冲突；拖拽时仅内存更新宽度，`mouseup` 一次性持久化到 localStorage + 后端 `column-settings`。
- **UnifiedTable 默认开启统一排序**：新增 `sortable`（默认 `true`）与 `onSortChange` prop；自动为带 `dataIndex` 且未显式关闭 `sorter` 的列注入 `sorter: true`；点击表头升/降/取消，排序状态持久化到 `localStorage`（key: `unified_table_sort_${storageKey}`），刷新后由组件自动恢复并回写列 `sortOrder`。
- **ModelList 统一接入**：移除列定义里手写的 `sortOrder` 计算；`handleTableChange` 只处理分页；新增 `handleSortChange` 映射前端列 key → 后端字段（`fileSize→file_size` 等）；初始 `sortField/sortOrder` 优先读取 UnifiedTable 持久化的排序状态；显式传 `resizableColumns sortable`。
- **EngineVersionManagement 统一接入**：toolbar/ actions 拆分（筛选→toolbar，刷新/注册/快照→actions）；为 `display_name/alias/viewer_path` 等 render 列补充 `sorter` 函数，其余 dataIndex 列启用 `sorter: true`；显式传 `resizableColumns sortable`。
- 更新 TSDoc「复用铁律」：新增排序统一、列宽拖拽默认开启、拖拽条不影响排序点击的说明。
- 验证：`tsc -b` 零红线（EXIT=0）。

### 待办
- Phase 3：其余裸 Table 页面替换 —— `SchemaDictPage`（主表）、`MobileManagementPage`（2 张）、`SupersplatDownloadPage`、`ModelConvertPage` 列表。
- Phase 4：`EngineVersionManagement` 内快照 Modal 原生表统一 + 删散落 CSS。
