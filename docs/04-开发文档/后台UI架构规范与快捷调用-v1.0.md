# 后台 UI 架构规范与快捷调用 v1.0

> 交付日期：2026-11-14　·　入口：`/admin/ui-architecture`（与「模板库」同级，分组「引擎管理」）
> 目的：终结「每次布局 UI 都没有参考、要花大量时间纠正」——把散落在代码里的规范收敛成**一份可读真源 + 一个网格化页面 + 一套随用随取的快捷调用**。
>
> **v1.1 增补（2026-11-14）**：新增「本系统架构」独立页签（全系统前后端 / 手机端 / 3D 引擎真实技术全景），
> 详见 `后台UI架构库-v1.1-交付总览.md`。本文以下事实与数量已按 v1.1 就地修正。
>
> **v1.2 增补（2026-11-14）**：顶部布局改为「单行导航」——页头 = 元信息 + 筛选下拉 + 动作按钮，
> 下方胶囊页签为**唯一一排主导航**（原「终端视角」独立一排 Segmented 已移除）。详见本文第九节。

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
| 移动端 | **共享 H5 内核 + 微信小程序 / Capacitor / 鸿蒙三个原生薄壳**（v1.1 事实修正）；无 Flutter / UniApp / RN 跨端 UI 体系 |

**选型决策：保持 Ant Design 5，不引入 TDesign / Flutter / 第二套 UI 库。**
理由：后台 40+ 模块全基于 antd，主题已定制完成；TDesign 的核心价值是「同一 Token 下 React + Flutter 双端实现」，而本项目没有 Flutter 端，迁移等于全量重写且收益为零。项目**本来就有** Token 真源，缺的只是一个可视化入口——这才是本次要补的。
v1.1 修正：移动端**确实有**三个原生薄壳（小程序 / Capacitor / 鸿蒙），但它们都加载同一套 `viewer26` H5 与 `design-tokens.css`，不构成第二套 UI 设计体系；要拒绝的是「引入第二套 UI 组件库」，不是「存在原生壳」。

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
| 全部 | 9 个（v1.1 增「本系统架构」） | 一套真源服务所有终端 |
| 后台 Web | 7 个（含 Table/Tag/Form 样板） | Table/Tag 样式由 `theme.ts` 组件 Token 控制，页面禁止覆盖 |
| 前台 Web | 6 个（色板 / Card / Button） | 用 `design-tokens.css` 暗色色板，不引入后台数据密集组件 |
| 手机端 H5 | 6 个（含「手机端 H5」专属页） | 禁 Table、触控目标 ≥44px、<768px 单列 |
| 后端 | 6 个（含「接口契约」专属页） | 不需要色板，需要字段命名/响应包装/错误格式/分页契约 |

页面「架构总览」里的**终端差异矩阵**用网格表格把上述关系画出来，一眼看清谁需要哪些页签。

### 调用层 · 从「查文档」变成「一键注入上下文」

| 能力 | 触发 | 用途 |
|:---|:---|:---|
| **全局快捷面板** | `Ctrl / ⌘ + Shift + U`（后台任意页面）或右下角紫色灯泡 | 不离开当前页面，抽屉内直接复制样板；`Esc` 关闭 |
| **复制给 AI** | 页头主按钮 / 抽屉内按钮 / 页内 `G` | 把当前视角规范生成 Markdown 并复制 |
| **导出 JSON** | 页头按钮 | 结构化真源给后端/手机端/其它工具 |
| **URL 深链** | `?terminal=admin-web&tab=components&spec=table` | 可存书签，AI 可直接给链接定位到具体样板 |
| **页签快捷键** | 数字 `1~9`（`2` = 本系统架构） | 架构库内一键切页签 |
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

反例清单 15 条、接口契约 7 条、移动端规范 8 条、新增页面落地清单 9 步，都在页面「反例与索引」页签与真源数据里。

---

## 四、改动文件清单（严格增量，零入侵）

| 文件 | 类型 | 说明 |
|:---|:---|:---|
| `admin/modules/ui-architecture/uiArchitectureSpec.ts` | 新增 | **规范单一真源**（技术栈/分层/Token/组件/反例/终端/契约/移动端/AI 上下文生成） |
| `admin/modules/ui-architecture/UIArchitecturePage.tsx` | 新增 | 网格化页面：9 页签、终端视角、URL 深链、快捷键 |
| `admin/modules/ui-architecture/ComponentPreviews.tsx` | 新增 | 7 套真实 antd 组件预览 |
| `admin/modules/ui-architecture/UiSpecToolbar.tsx` | 新增 | 页头动作区 + 终端筛选下拉（v1.2 拆分） |
| `admin/modules/ui-architecture/TerminalPanes.tsx` | 新增 | 终端差异矩阵 / 接口契约 / 移动端 / 快捷调用卡 |
| `admin/modules/ui-architecture/UiSpecQuickAccess.tsx` | 新增 | 全局快捷键抽屉 + 浮动按钮 |
| `admin/modules/ui-architecture/uiArchitecture.css` | 新增 | 全部颜色取 `--uia-*` 变量（由 Token 注入），light/dark 自适应 |
| `admin/core/menu/registry.ts` | 修改 +2 行 | `componentRegistry` 与 `componentKeyToRoute` 各加一条 |
| `admin/layout/components/AdminLayout.tsx` | 修改 +2 行 | 1 行 import + 1 行挂载 `<UiSpecQuickAccess />`，与已有 `AiDock` 同模式 |
| `backend/database/migrations/seed_ui_architecture_menu.py` | 新增 | 幂等菜单种子，按「模板库」父级定位，严格同级 |
| `tests/verify_ui_architecture.mjs` | 新增 | 运行时取证单脚本（52 项断言 + 7 张截图） |

未改动：抠图/抽帧/命名/时间轴/URL 模式、现有 40+ 后台页面业务逻辑、`App.tsx` 路由表。

---

## 五、验收结果（2026-11-14）

| 项 | 结果 |
|:---|:---|
| `tsc -b` | **EXIT=0**（零红线） |
| 运行时取证 `tests/verify_ui_architecture.mjs` | **52/52 通过，0 pageerror**（v1.2 复跑） |
| 菜单同级 | `nav_menus` 中新菜单 `parent_id=479d4550…` 与「模板库」完全相同；接口 `/api/v1/nav-menus` 实时返回 |
| 终端视角 | 全部 9 页签 → 后端 6 页签（含接口契约、不含组件样板）→ 手机端 6 页签，过滤生效 |
| URL 深链 | `?terminal=admin-web&tab=components&spec=table` 直达 Table 样板，预览 3 行数据 + 代码块 |
| 全局快捷键 | 在**模板库页面**按 `Ctrl+Shift+U` 唤起抽屉成功 |
| 旧页面回归 | 模板库 `.tpl-lib-page` 正常渲染，未受影响 |
| 截图 | `tests/data/ui-architecture/01~06.png` |

**阴性对照**：把终端 Profile 的 `tabs` 改成全量 →「后端视角 6 页签」断言必须变红；移除 `registry.ts` 任一条映射 → 页面会回落到仪表盘；移除 seed → 侧栏不再出现入口。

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

---

## 八、布局密度规范（2026-11-14 追加 · 本轮界面优化）

### 8.1 问题：横幅与页头把列表挤出首屏

初版在内容区顶部堆了 5 层，列表/网格要到 y≈377px 才开始：

| 层 | 初版 | 问题 |
|---|---|---|
| 页头栏 | 大标题 + 副标题 + 3 个 Tag，约 60px | 副标题复述 8 个页签名称 → 零信息增量；侧边栏已高亮当前位置 |
| 工具条 | 终端视角 + 操作按钮 | 控件本身必要，但**独立一整排**不合理（v1.2 已降级为页头内下拉，见第九节） |
| **全宽 Alert 横幅** | 「当前视角…」约 68px | 与页签条重复解释视角 |
| 页签条 | 9 个胶囊 | **真正完成归类的层**，应成为主体入口 |
| **全宽 Alert 横幅** | 各页签说明约 68px | 把表格/网格整体下推 |

### 8.2 规则：渐进披露（信息一条不丢，默认不占版面）

1. **禁止在列表/表格上方放全宽 `<Alert>` 说明横幅** → 统一用 `InlineHint.tsx`：
   `图标 + 一行短句（过长省略）+ ? 图标`，完整说明收进 Tooltip。实测高度 **26px**（旧横幅 60~76px）。
2. **页头压成一行元信息条**：标题 + 版本 + 技术栈 + 一个 ⓘ 图标（原副标题全文在 Tooltip 里），实测 **29px**。
3. **视角说明不再单独成条**：移入 `Tabs` 的 `tabBarExtraContent.right`，早期显示 `ⓘ 全部 · 8 页签`；v1.2 起**只留 ⓘ 图标**（文字会抢 110px，把 9 个页签挤成两排），完整 `desc + highlight + 已筛出 N/总数 页` 收进 Tooltip。
4. 页签条 `nav` / `nav-wrap` 放开 `overflow: visible`，避免页签换行时被 antd 默认裁切遮住下方列表。
5. 上述 2 条反例已写入 `ANTI_PATTERNS`，因此 **`buildAiContext()` / `buildSpecJson()` 会自动带上**，以后「复制给 AI」生成的界面不会再堆横幅。

### 8.3 量化结果（Playwright 实测，viewport 1600×1000）

| 指标 | 优化前 | 优化后 |
|---|:--:|:--:|
| 全宽 Alert 横幅 | 2 条 | **0** |
| 页头高度 | ~60px | **29px** |
| 轻提示高度 | ~68px | **26px** |
| 首张网格卡 y | ≈377px | **≈340px** |
| 5 张决策卡最低卡底 | 719px（含首轮压缩） | **663px** |
| 首屏可见内容 | 1 行卡片 | **2 行卡片 + 终端矩阵表格** |

组件样板页同步受益：真实 Table 预览与可复制代码块均进入首屏，不再需要滚动。

### 8.4 验收（`tests/verify_ui_architecture.mjs`，v1.2 为 52/52）

- **G1/G9 阴性对照**：页面内 `.ant-alert` 必须为 0、页头不得出现副标题文字 —— 把旧横幅/副标题改回来即变红。
- **G6/G7 真阴性对照**：临时向 DOM 塞回两条 68px 模拟横幅，决策卡最低卡底必须从 **663px → 841px**（超出 700px 首屏窗口）⇒ 证明判据锁得住问题，不是拍脑袋阈值。
- **G5/G10 信息不丢**：hover `?` / ⓘ 图标，Tooltip 必须能取回结论全文与副标题全文。
- **A~F 全量回归**：9 页签、终端过滤、URL 深链、组件预览、全局 `Ctrl+Shift+U` 抽屉、既有模板库页面、零 pageerror 全部保持通过。
- 取证坑：hover 触发的 Tooltip 会浮在工具条上方挡住后续点击，脚本取证完必须 `mouse.move(4,4)` 移开再继续。

### 8.5 改动范围（纯布局，零逻辑变更）

`UIArchitecturePage.tsx`（JSX 结构）、`UiSpecToolbar.tsx`（删重复 Tag）、`TerminalPanes.tsx`（4 处 Alert 换 InlineHint）、`uiArchitecture.css`（间距/新样式）、新增 `InlineHint.tsx`、`uiArchitectureSpec.ts`（+2 反例 +1 文件索引）。
所有状态、URL 深链、快捷键、复制/导出、终端过滤、组件预览逻辑**一行未改**；`tsc -b` EXIT=0。

---

## 九、v1.2 单行导航布局（2026-11-14 追加）

### 9.1 问题：两排「长得一样」的页签

初版顶部有三层控件：页头元信息行、**「终端视角」Segmented 一排高亮胶囊**、**内容 Tabs 一排高亮胶囊**（右侧还散着 3 个动作按钮与「ⓘ N 页签」说明）。用户反馈「上下两个页签看着不合理、操作不合理」：

| 维度 | 控件 | 职责 | 混淆点 |
|:---|:---|:---|:---|
| 筛选 | Segmented 胶囊 | 选适用终端 | 看起来像一级页签 |
| 导航 | Tabs 胶囊 | 选内容分类 | 看起来像二级页签 |
| 动作 | 3 个 Button | 导出 / 复制 / 说明 | 混在筛选行里，让该行更像导航条 |

更糟的是：**切筛选会让下排页签 9→7→6→5 自己变短**，数字键对应项也跟着变，操作不可预期；「ⓘ N 页签」与页头 ⓘ 还在复述同一句说明。

### 9.2 方案对比与决策

| 方案 | 做法 | 结论 |
|:---|:---|:---|
| A 只换皮 | 上排改 Radio，下排不动 | 仍是两排导航，认知问题未解 |
| B 页签恒定 9 个 | 视角只过滤内容 | 后台视角会看到「接口契约 / 手机端」等无关页签，且要改过滤逻辑与真源，风险高 |
| **C 单行导航（采纳）** | 视角降为带边框下拉、与动作按钮同放页头；页签条独占一整行 | 一页只留一排主导航；筛选/导航/动作形态一眼可分；省一整行；**过滤逻辑、深链、快捷键、导出零改动** |

采纳 C，并让**筛选选项直接标页数**（`后台 Web · 7 页` … `后端 · 6 页`），把「页签会变短」在选择前讲清楚。

### 9.3 落地与实测（viewport 1600×1000，内容区可用宽 1258px）

1. 筛选器 `Segmented` → `Select`（带边框下拉），页头右侧与动作按钮同排，中间竖线分组。
2. 动作按钮从筛选行移到页头右侧（`size="small"`，页头 33px）。
3. 页签条 **只保留 `tabBarExtraContent.right` 的 ⓘ 图标**，说明文字收进 Tooltip（文字会占 110px）。
4. 页签内边距 `8px 16px → 8px 12px`，9 个胶囊保持**同一行**。
5. 页头 `padding-bottom 6px → 4px`（实测小按钮高 28px，28+4+边框 1=33px）。

| 指标 | 旧布局 | v1.2 | 判据 |
|:---|:--:|:--:|:---|
| 顶部行数 | 3 行（页头 / 筛选工具条 / 页签） | **2 行** | G12 页头→页签底 ≤96px |
| 页签行数 | 1 行（初版）→ 中间版本被挤成 2 行 | **1 行** | G14 |
| 页头 + 导航实测高度 | 132px | **81px** | G12 |
| 5 张决策卡最低卡底 | 674px | **616px** | G6 ≤700px |

**关键踩坑**：曾把筛选器放进 `Tabs` 的 `tabBarExtraContent.left`，实测占 229px，页签只剩 919px ⇒ 9 个胶囊被挤成 **7+2 两排**，等于换个形式又变回「上下两排页签」。最终把筛选器移回页头、页签条独占整行才解决。

### 9.4 验收判据（`tests/verify_ui_architecture.mjs`，52/52）

- **G11**：页面内 `.ant-segmented` = 0、`.uia-terminal-select` = 1、`.uia-tabs` = 1 ⇒ 改回顶部 Segmented 必红。
- **G12/G13**：页头→页签底 ≤96px；阴性对照塞回 58px 旧筛选行 ⇒ 155px 必红。
- **G14/G15**：9 个页签同一行；阴性对照「筛选器塞回导航条 + 恢复旧 16px 内边距」⇒ 回到 2 行必红（两个条件必须一起回退，只塞筛选器因内边距已收紧仍挤得下，会假绿）。
- **B0**：筛选选项文本含 `全部 · 9 页` / `后端 · 6 页`，数量变化可预期。
- **A~F 全量回归**：9 页签、终端过滤、深链、组件预览、全局抽屉、模板库页面、0 pageerror 全部保持。

### 9.5 取证脚本自身的可靠性修复（不计入产品逻辑）

- 登录与页签等待从**固定 sleep** 改为 `waitForFunction` 主动等「登录框 / 目标页」出现，避免 Vite 冷编译赌输导致整脚本假红。
- 新增 `openReady(page, url, ready)`：等目标元素**真实可见**，超时确定性重进一次；产品真坏时两次都超时仍抛异常，不放宽任何判据。
- 阴性对照用**克隆节点**占位，不移动 React 管理的真实 DOM（移动真实节点会弄乱组件树、导致后续页面渲染不出来）。
- 连续两次运行均 52/52，0 失败。

### 9.6 改动范围（纯布局 + 真源反例，零业务逻辑变更）

`UIArchitecturePage.tsx`（JSX 结构 / Tooltip 文案）、`UiSpecToolbar.tsx`（拆为动作区 + 筛选器）、`uiArchitecture.css`（页头/筛选器/页签样式）、`uiArchitectureSpec.ts`（v1.2 + 2 反例 + 1 清单 + 1 文件索引 + 1 快捷调用）、`tests/verify_ui_architecture.mjs`（B0 / G11~G15 + 等待健壮性）。
terminal 状态、视角过滤、URL 深链、数字键 1~9、复制给 AI、导出 JSON、AI 上下文**全部未改**；`tsc -b` EXIT=0；后端无需重启。
