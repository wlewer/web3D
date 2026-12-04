# 后台 UI 架构库 v1.1 ~ v1.2 · 交付总览

> 日期：2026-11-14　·　入口：`/admin/ui-architecture` → 页签「**本系统架构**」（第 2 个，快捷键 `2`）
> 深链：`?terminal=all&tab=system`　·　v1.0 基线见 `后台UI架构规范与快捷调用-v1.0.md`（已就地修正过时事实）
> **v1.2 增补**：顶部改为单行导航（筛选下拉进页头、页签条独占一行），详见第八节与 v1.0 文档第九节。

---

## 一、本次做了什么（What was done）

按「web3D 最好有个单独的页签表示咱们本系统使用了哪些技术架构，前后端手机端等必须完善好」的诉求，在既有 UI 架构库中新增**独立页签「本系统架构」**，用**实测代码**而非推测，呈现全系统真实技术构成。

| 维度 | 数量 | 说明 |
|:---|:---:|:---|
| 运行终端 / 运行形态 | 8 类 | 后台 Web、前台 Web、手机 H5、微信小程序、Capacitor App、鸿蒙、viewer26、后端服务 |
| 技术条目 | 57 项 | 分 9 层，每条带 `source` 证据文件路径与 `status` |
| 技术分层 | 9 层 | 终端 / 前端框架 / UI 体系 / 3D 引擎 / 移动原生壳 / 后端 / 数据 / AI·3D 算法 / 工程部署 |
| 关键调用链 | 5 条 | 后台渲染、3D 上屏、小程序查看、视频抽帧、语音导览 |
| 顶层页签 | 8 → 9 | 新增 `system`，所有 5 个终端视角均可见 |

**同时修正了一处事实错误**：原规范断言「移动端是同仓库 H5，不是小程序 / 未使用小程序跨端栈」。实测仓库中确实存在 `mobile-apps/miniprogram`（原生微信小程序，`app.json` 注册 9 页 + three-platformize）、`mobile-apps/capacitor-app`（Capacitor 8，20+ 个真机 debug APK）、`mobile-apps/harmonyos`（ArkTS + `<Web>` 薄壳）。修正后的口径为：**不引入第二套 UI 设计体系，但移动端确有 3 个原生薄壳，它们都复用同一套 `viewer26` H5 与 `design-tokens.css`**。

---

## 二、关键决策（Key decisions）

1. **独立页签，不合并进「技术栈」**：`技术栈` 保留为 UI 规范速查（18 项，写后台页面时看）；`本系统架构` 是全系统权威全景（架构评审 / 新人 / 复制给 AI 时看）。两者定位不同，标题里互相指路，避免混淆。
2. **真源仍只有一份**：全部数据落在 `uiArchitectureSpec.ts` 的 `SYSTEM_ENDPOINTS / SYSTEM_TECH / SYSTEM_LAYERS / SYSTEM_FLOWS`；UI 层技术条目通过 `uiTech()` 从 `TECH_STACK` **派生**，版本不二次抄写，杜绝两份清单漂移。
3. **每条技术必带证据文件 + 状态**：`source` 全部逐个 existence 校验；`status` 如实区分 `在用` / `实验/探针`（小程序 / Capacitor / 鸿蒙标后者），不把真机探针写成生产架构。
4. **沿用既有 UI 规范**：图标化 `InlineHint` 一行提示、Row/Col 网格、antd Tag、Token 变量，**不放全宽 Alert**（用户上一轮明确反对横幅遮挡列表）；长说明收进 Tooltip。
5. **不新增顶层终端视角**：3 个原生壳在新页签内按端呈现，避免 Segmented 拥挤与既有视角回归。

---

## 三、接线清单（防止「数据备好但没接上」）

新增一个页签共需同步 8 处，本次全部接上并逐条用运行时判据锁住：

| # | 位置 | 内容 |
|:--|:---|:---|
| 1 | `uiArchitectureSpec.ts` → `TAB_KEYS` | 加 `system`（第 2 位） |
| 2 | 同上 → `TERMINALS[].tabs` | 5 个视角全部加入 `system` |
| 3 | `TerminalPanes.tsx` → `TAB_LABEL` | 加 `system: '本系统架构'`（矩阵表头自动跟随） |
| 4 | `UIArchitecturePage.tsx` → `tabItems` | 挂 `<SystemArchPane />` |
| 5 | 同上 → 快捷键 | `1~8` → `1~9`，Modal 说明同步 |
| 6 | 同上 → `buildAiContext` | 插入「本系统真实技术架构」段（终端表 / 分层 / 链路），后续章节编号顺延 |
| 7 | 同上 → `buildSpecJson` | 新增 `systemArchitecture` 字段 |
| 8 | `SOURCE_FILES` / `ANTI_PATTERNS` / `NEW_PAGE_CHECKLIST` / `QUICK_ACTIONS` / `UI_ARCH_META` | 索引、反例、清单、快捷说明、版本 `v1.1` |

新增文件：`SystemArchPane.tsx`（视图，不存文案）、`uiArchitecture.css` 追加 `.uia-sys-*` 样式（全部取 `--uia-*` Token）。
另有 `MOBILE_RULES` 增加 3 条原生壳真实约束（`wb=1`、30s 看门狗、薄壳复用），`MobilePane` 的过时提示同步修正。

---

## 四、验收判据与结果

**质量闸门**：`tsc -b --pretty false` → `EXIT=0`（零红线）。

**运行时取证**：`node tests/verify_ui_architecture.mjs` → **46 通过 / 0 失败**，0 `pageerror`。
截图：`tests/data/ui-architecture/07-system-arch.png`（新页签）、`01-overview-all.png`（总览）。

| 判据 | 结果 | 阴性对照（改回旧写法必须变红） |
|:---|:---|:---|
| A3 全部视角 9 页签 | 9 | — |
| S2 组件接线 | `.uia-system-pane` = 1 | `tabItems` 漏接组件 ⇒ 必红 |
| S4 覆盖真实移动端三壳 | 含微信小程序 / Capacitor / 鸿蒙 | 退回旧「只是 H5」文案 ⇒ 必红 |
| S6 实验/探针如实标注 | 3 个 | 全写成「在用」⇒ 必红 |
| S8 每条技术都有证据 | 空 `source` = 0 | 删任一 `source` ⇒ 必红 |
| S11 导出 JSON 同源 | `systemArchitecture` 8 / 57 / 5 | 漏接 `buildSpecJson` ⇒ 必红 |
| S12 复制给 AI 同源 | Markdown 含真实架构段 | 漏接 `buildAiContext` ⇒ 必红 |
| **S13 数字键 2 切页** | 切到「本系统架构」 | **视角 `tabs` 漏接 `system` ⇒ 按 2 会落到「技术栈」，必红** |
| S14 终端差异矩阵 | 含「本系统架构」行 | 漏接 `TAB_LABEL` ⇒ 必红 |
| G6 决策卡落首屏 700px | **674px** | 塞回两条旧全宽 Alert ⇒ **852px，必红** |
| G3 / G8 轻提示 / 页头 | 26px / 29px | 旧横幅 60~76px |

---

## 五、本轮踩到的坑（重要，会复发）

### 1. Vite dev 缓存了一份**空 CSS**（本次 3 条判据假红的真因）

- **现象**：`tsc` 正常、页面能渲染、但 `.uia-header` 的 `<h4>` 宽度被撑成 1300px、`.uia-hint-text` 计算样式回落成 antd 默认 `14px / white-space: normal`，G3/G8 从 26/29px 变 44px，G6 内容整体下移。
- **取证**（不是猜）：`curl http://127.0.0.1:5173/src/admin/modules/ui-architecture/uiArchitecture.css` 返回 `const __vite__css = ""`；浏览器 `document.styleSheets` 里搜不到任何 `.uia-hint` 规则。磁盘文件是好的。
- **修法**：轻微触碰 CSS 文件（追加一行版本注释）让 Vite 重新 transform，再 curl 确认返回 12KB 且含 `uia-hint-text`；**无需改业务代码、无需重启进程**。若再复发且触碰无效，才重启一次前端 dev server。
- **教训**：布局判据突然集体变红时，先确认「样式表真的加载了」，不要急着放宽阈值或改 flex 逻辑。

### 2. 文案变长会真实撑高卡片

`DECISIONS` 第 3 条改为 6 行说明后，整行决策卡被撑高，G6 从 ~700px 涨到 795px。修法不是放宽阈值，而是：压缩该条说明（细节归位到「本系统架构」页签）+ `.uia-decision-reason` 加 3 行 `-webkit-line-clamp` + Tooltip 看全文 → **674px**。符合既有「说明收进图标、默认不占版面」原则。

---

## 六、风险提示 / 部署 / 常见坑

**风险**
- `SYSTEM_*` 是 **2026-11-14 的代码快照**；依赖升级或新增端后不同步会过期，AI 会照旧版本生成代码。已写入反例清单与「新增页面清单」第 8 条。
- `实验/探针` 端（小程序 / Capacitor / 鸿蒙）有真机产物但未作为正式发布端，做设计决策时不要当成已上线能力。
- 本页签是**纯前端静态数据**，无后端接口、无 DB 迁移、不改动任何业务链路，回归面仅限架构库自身。

**dev 环境**
- 前端 `npm run dev`（5173）+ 后端 8000（提供 `nav_menus` 菜单）；改 `.ts/.tsx/.css` 后靠 Vite HMR。
- 若出现「样式全失效」先按第五节第 1 条排查 CSS 是否为空，再考虑重启 Vite。
- 后端**不需要重启**（本次未改任何 Python 代码）。

**prod 环境**
- `npm run build` 出静态产物，由 FastAPI StaticFiles / Nginx 托管即可；菜单记录已由 `seed_ui_architecture_menu.py` 幂等入库，无需再执行。
- 构建前跑一次 `tsc -b` 与 `node tests/verify_ui_architecture.mjs`（需 dev 服务在线）。

**常见坑**
1. 新增页签只改 `tabItems`、忘了 `TERMINALS[].tabs` → 切终端后页签消失、数字键错位（S13 专锁此项）。
2. 只加数据、忘了 `buildAiContext` / `buildSpecJson` → 「复制给 AI」「导出 JSON」仍是旧架构（S11/S12 专锁）。
3. `uiTech()` 引用名写错时页面会显示「⚠️ 真源缺失」而不是静默给旧版本，看到该字样请核对 `TECH_STACK` 的 `name`。
4. 证据路径写错：S8 只能查「不为空」，查不了「是否存在」，改数据前先 `ls` 核对路径。
5. 说明文字写太长会撑高卡片挤出首屏（G6）；长文本一律 Tooltip + 行截断。

---

## 七、后续可选项（未做，不影响本次交付）

- 若后续小程序 / Capacitor / 鸿蒙正式发布，把 `SYSTEM_ENDPOINTS[].status` 从 `实验/探针` 更新为 `在用`，并在 note 补发布证据。
- 若团队希望每个原生壳有独立终端视角，可在 `TERMINALS` 增加视角（需同步抽屉 `Segmented` 宽度与验证脚本数量断言）。
- `SYSTEM_TECH` 可按需接入 CI：从 `buildSpecJson()` 导出 JSON，与 `package.json` / `requirements.txt` 做版本一致性校验（目前靠人工 `source` 证据 + 反例清单约束）。

---

## 八、v1.2 增补：单行导航布局（2026-11-14）

**诉求**：用户反馈「上下两个页签看着不合理，操作很不合理」，要求更直白、简单、明确。

**根因**：顶部一排「终端视角」Segmented 与下排内容 Tabs **都是高亮胶囊**，视觉同构 ⇒ 分不清筛选与导航；切筛选还会让页签 9→7→6→5 自己变短，数字键对应项跟着变。动作按钮散在筛选行右侧，进一步把该行坐实成「导航条」。

**决策**（三方案对比后采纳 C）：

| 方案 | 判断 |
|:---|:---|
| A 只换皮（上排改 Radio） | 仍是两排导航，认知问题未解 |
| B 页签恒定 9 个、视角只过滤内容 | 后台视角会看到无关页签，且要改过滤逻辑与真源，风险高 |
| **C 单行导航（采纳）** | 筛选降为带边框下拉、与动作按钮同放页头；页签条独占一整行；过滤逻辑/深链/快捷键/导出零改动 |

**落地**：`UiSpecToolbar.tsx` 拆为页头动作区 + `TerminalFilter`（Select，选项标页数）；页头一行放完元信息 / 筛选 / 动作并用竖线分组；页签条右侧说明只留 ⓘ 图标、页签内边距收紧到 12px。真源同步 v1.2 + 2 条反例 + 1 条落地清单 + 1 个文件索引 + 1 条快捷调用（`buildAiContext` / `buildSpecJson` 自动带上）。

**实测**：顶部 3 行 → **2 行**；页头+导航 132px → **81px**；9 个页签始终同一行；决策卡最低卡底 674px → **616px**。

**验收**：`tsc -b` EXIT=0；`tests/verify_ui_architecture.mjs` **52/52 全绿，连续两次**，0 pageerror。新增 G11~G15（唯一一排主导航 / 导航区高度 / 页签不换行）与 B0（选项标页数），每条带阴性对照；G15 必须「筛选器塞回导航条 **且** 恢复旧 16px 内边距」两个条件一起回退才会变红，单个回退会假绿。

**踩坑**（已写入 v1.0 文档第九节）：
1. 筛选器放进 `tabBarExtraContent.left` 会占 229px，把 9 个页签挤成 7+2 两排 ⇒ 换个形式又变回「上下两排页签」。
2. 阴性对照必须插**克隆节点**，移动 React 管理的真实 DOM 会弄乱组件树、后续页面渲染不出来。
3. Vite 冷编译 / full-reload 与固定 `sleep` 竞态会造成整脚本假红（失败截图里页面其实已渲染）⇒ 改主动等待 + 确定性重进，判据一个没放宽。

**详细设计、实测数据与完整判据**：见 `后台UI架构规范与快捷调用-v1.0.md` 第九节。
