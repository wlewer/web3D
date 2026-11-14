# 后台 UI 架构规范与快捷调用 v1.0

> 交付日期：2026-11-14　·　入口：`/admin/ui-architecture`（与「模板库」同级，分组「引擎管理」）
> 目的：终结「每次布局 UI 都没有参考、要花大量时间纠正」——把散落在代码里的规范收敛成**一份可读真源 + 一个网格化页面 + 一套随用随取的快捷调用**。

---

## 一、先回答「咱们到底用哪套 UI 架构」

贴过来的 TDesign / Flutter / UniApp / GetLotUI 讨论属于**通用跨端选型科普，不适用于本项目**。实测结论：

| 项 | 结论 |
|:---|:---|
| 前端 | **React 18.3 + TypeScript 6 + Vite 8** |
| UI 组件库 | **Ant Design 5.29**（后台唯一），`@ant-design/icons` 5.6 |
| 主题 | `ConfigProvider` + `admin/core/config/theme.ts`（light/dark，10 语言 locale） |
| 全局设计变量 | `src/styles/design-tokens.css`（色板/间距/圆角/字号） |
| 路由 | `react-router-dom` 7；后台用 `useLocation` + `registry.ts` 解析（无硬编码路由表） |
| 菜单 | **后端 DB 驱动**：`nav_menus.component_key` → `registry.ts` 反查组件 |
| 后端 | FastAPI / Python 3.12 + SQLite(`web3d.db`) |
| 移动端 | 同仓库 H5，**无 Flutter、无 UniApp、无小程序跨端栈** |

**选型决策：保持 Ant Design 5，不引入 TDesign / Flutter / 第二套 UI 库。**
理由：后台 40+ 模块全基于 antd，主题已定制完成；TDesign 的核心价值是「同一 Token 下 React + Flutter 双端实现」，而本项目没有 Flutter 端，迁移等于全量重写且收益为零。项目**本来就有** Token 真源，缺的只是一个可视化入口——这才是本次要补的。

---

## 二、三层设计（顶尖做法：让规范同时服务「人」和「AI/代码」）

### 真源层 · 一份数据，跨语言可读
`uiArchitectureSpec.ts` 是**唯一真源**，所有文案、Token 值、组件规则、反例、接口契约都在这里；页面只是渲染它，不另存文案。

- 页面「**导出 JSON**」把同源数据导出为结构化文件，后端 Python / 手机端 / 其它 Agent 都能读，且与页面**不会漂移**（运行时生成，不是另存一份）。
- 页面「**复制给 AI**」生成当前终端视角的 Markdown 规范上下文，粘给 AI 即可按规范产出界面。

### 视图层 · 一套页面，多终端视角，不拆多套页
**结论：不按终端拆页面**——拆成"后台版/手机版/后端版"必然产生三份规范、三处漂移。做法是「一份真源 + 终端 Profile 过滤」，只改变可见页签与样板。

| 视角 | 可见页签 | 最该记住的一句话 |
|:---|:---|:---|
| 全部 | 8 个 | 一套真源服务所有终端 |
| 后台 Web | 6 个（含 Table/Tag/Form 样板） | Table/Tag 样式由 `theme.ts` 组件 Token 控制，页面禁止覆盖 |
| 前台 Web | 5 个（色板 / Card / Button） | 用 `design-tokens.css` 暗色色板，不引入后台数据密集组件 |
| 手机端 H5 | 5 个（含「手机端 H5」专属页） | 禁 Table、触控目标 ≥44px、<768px 单列 |
| 后端 | 5 个（含「接口契约」专属页） | 不需要色板，需要字段命名/响应包装/错误格式/分页契约 |

页面「架构总览」里的**终端差异矩阵**用网格表格把上述关系画出来，一眼看清谁需要哪些页签。

### 调用层 · 从「查文档」变成「一键注入上下文」

| 能力 | 触发 | 用途 |
|:---|:---|:---|
| **全局快捷面板** | `Ctrl / ⌘ + Shift + U`（后台任意页面）或右下角紫色灯泡 | 不离开当前页面，抽屉内直接复制样板；`Esc` 关闭 |
| **复制给 AI** | 页头主按钮 / 抽屉内按钮 / 页内 `G` | 把当前视角规范生成 Markdown 并复制 |
| **导出 JSON** | 页头按钮 | 结构化真源给后端/手机端/其它工具 |
| **URL 深链** | `?terminal=admin-web&tab=components&spec=table` | 可存书签，AI 可直接给链接定位到具体样板 |
| **页签快捷键** | 数字 `1~8` | 架构库内一键切页签 |
| **复制当前样板** | `C` | 组件样板页一键复制代码 |

输入框聚焦时页内快捷键不拦截；组合键不与编辑操作冲突。全屏/撑满型编辑器只隐藏浮动按钮，快捷键仍可用。

---

## 三、以后写 Table / Tag / 卡片怎么抄

规范集中在 `uiArchitectureSpec.ts → COMPONENT_SPECS`，7 套样板：**页面容器 / 网格 Row·Col / 数据表格 Table / 标签 Tag / 卡片 Card / 表单弹窗 / 按钮操作区**。每套含「必须遵守」规则 + 可复制代码 + 真实 antd 渲染预览（页面自身就是活样板，颜色全部取自 `theme.useToken()`）。

高频硬规则：
- 颜色/间距/圆角/字号**一律取 Token**，禁止 `#1890ff`、`padding: 13px`、`borderRadius: 7px`。
- `Table` 必写 `rowKey`（禁止数组下标）、统一 `pagination`、样式交给 `components.Table`，页面不覆盖。
- `Tag` 用统一 `STATUS_COLOR` 状态色映射，禁止每页各挑颜色。
- 网格统一 `Row gutter={[20,20]}` + `Col xs24/sm12/md8/lg6/xl4`，禁手写魔法 `minmax`。
- `Card` 的 `hoverable` 与 `onClick` 必须成对；媒体区固定高度防跳动。
- 新增页面只改 `registry.ts` 两处 + 一条幂等 seed，**不动 `App.tsx`**。

反例清单 9 条、接口契约 7 条、移动端规范 8 条、新增页面落地清单 7 步，都在页面「反例与索引」页签与真源数据里。

---

## 四、改动文件清单（严格增量，零入侵）

| 文件 | 类型 | 说明 |
|:---|:---|:---|
| `admin/modules/ui-architecture/uiArchitectureSpec.ts` | 新增 | **规范单一真源**（技术栈/分层/Token/组件/反例/终端/契约/移动端/AI 上下文生成） |
| `admin/modules/ui-architecture/UIArchitecturePage.tsx` | 新增 | 网格化页面：8 页签、终端视角、URL 深链、快捷键 |
| `admin/modules/ui-architecture/ComponentPreviews.tsx` | 新增 | 7 套真实 antd 组件预览 |
| `admin/modules/ui-architecture/UiSpecToolbar.tsx` | 新增 | 页头工具条 |
| `admin/modules/ui-architecture/TerminalPanes.tsx` | 新增 | 终端差异矩阵 / 接口契约 / 移动端 / 快捷调用卡 |
| `admin/modules/ui-architecture/UiSpecQuickAccess.tsx` | 新增 | 全局快捷键抽屉 + 浮动按钮 |
| `admin/modules/ui-architecture/uiArchitecture.css` | 新增 | 全部颜色取 `--uia-*` 变量（由 Token 注入），light/dark 自适应 |
| `admin/core/menu/registry.ts` | 修改 +2 行 | `componentRegistry` 与 `componentKeyToRoute` 各加一条 |
| `admin/layout/components/AdminLayout.tsx` | 修改 +2 行 | 1 行 import + 1 行挂载 `<UiSpecQuickAccess />`，与已有 `AiDock` 同模式 |
| `backend/database/migrations/seed_ui_architecture_menu.py` | 新增 | 幂等菜单种子，按「模板库」父级定位，严格同级 |
| `tests/verify_ui_architecture.mjs` | 新增 | 运行时取证单脚本（22 项断言 + 6 张截图） |

未改动：抠图/抽帧/命名/时间轴/URL 模式、现有 40+ 后台页面业务逻辑、`App.tsx` 路由表。

---

## 五、验收结果（2026-11-14）

| 项 | 结果 |
|:---|:---|
| `tsc -b` | **EXIT=0**（零红线） |
| 运行时取证 `tests/verify_ui_architecture.mjs` | **22/22 通过，0 pageerror** |
| 菜单同级 | `nav_menus` 中新菜单 `parent_id=479d4550…` 与「模板库」完全相同；接口 `/api/v1/nav-menus` 实时返回 |
| 终端视角 | 全部 8 页签 → 后端 5 页签（含接口契约、不含组件样板）→ 手机端 5 页签，过滤生效 |
| URL 深链 | `?terminal=admin-web&tab=components&spec=table` 直达 Table 样板，预览 3 行数据 + 代码块 |
| 全局快捷键 | 在**模板库页面**按 `Ctrl+Shift+U` 唤起抽屉成功 |
| 旧页面回归 | 模板库 `.tpl-lib-page` 正常渲染，未受影响 |
| 截图 | `tests/data/ui-architecture/01~06.png` |

**阴性对照**：把终端 Profile 的 `tabs` 改成全量 →「后端视角 5 页签」断言必须变红；移除 `registry.ts` 任一条映射 → 页面会回落到仪表盘；移除 seed → 侧栏不再出现入口。

---

## 六、部署 / 使用 / 常见坑

- **无需重启后端**：菜单是 DB 直读，seed 执行后接口已实时返回新菜单（已实测）。
- **前端热更**：Vite dev 5173 自动生效；生产需重新 `npm run build`。
- **菜单分组默认折叠**：「UI 架构库」在「引擎管理」分组下，需先展开分组才能看到（与「模板库」一致，非缺陷）。
- **给 AI 用的最短提示词**（可直接复制）：
  > 写后台页面前先读 `src/web-frontend/src/admin/modules/ui-architecture/uiArchitectureSpec.ts`，严格按其中的设计 Token 与 `COMPONENT_SPECS` 样板产出；禁止魔法值，禁止自绘表格，禁止引入第二套 UI 库。
- **维护纪律**：改 `theme.ts` / `design-tokens.css` / `registry.ts` 后，同步更新 `uiArchitectureSpec.ts` 的对应条目，否则页面会展示过期值。建议把这条写进 code review checklist。

## 七、后续可选（未纳入本轮）

- `uiArchitectureSpec.ts` 目前约 400 行，超过模块规范建议的 200 行；如需严格合规，可按「决策/技术栈/Token/组件/终端/契约」拆成多个数据模块并由 `index.ts` 汇总（纯重构，不改行为）。
- 把「复制给 AI」的内容做成 CI 可校验的快照（`buildSpecJson()` 产物入库），用于检测规范被无意篡改。
- 组件样板可增加「复制到剪贴板并跳转到新页面」的脚手架动作（需新后端/前端写入能力，独立 PR）。
