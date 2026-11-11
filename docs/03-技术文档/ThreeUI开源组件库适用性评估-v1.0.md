# ThreeUI 开源组件库适用性评估 - v1.0

> 评估对象：`MengTo/threeui`（threeui.com）开源 Community 版，npm 包 `@designcodeio/threeui`
> 评估日期：2026-11-08
> 结论性质：**可借鉴形态，不建议作为依赖引入**；对"世界坐标数据面板"核心需求 **无直接替代能力**

---

## 0. 一句话结论

ThreeUI 是一套**面向营销官网/作品集的 three.js 视觉组件画廊**（着色器背景、玻璃按钮、开关、加载动画、落地页模板、装饰性 3D 小场景），
不是**数字孪生数据 UI 体系**。它能补的是"官网/演示层的视觉档次"，补不了"数据卡片、仪表牌、点检表、空间导航、围栏、地面导引"这些我们真正欠缺的东西。
因此：**不 `npm install`，按目录挑单个 MIT 源文件改造复用；它的"组件目录 + 契约 + MCP 可检索安装"的产品形态对我们更有价值。**

---

## 1. 它到底是什么（实测证据，非宣传口径）

| 项 | 实测值 | 取证方式 |
| --- | --- | --- |
| 许可证 | MIT（Copyright 2026 Meng To） | 仓库 `LICENSE` 原文 |
| 组件规模 | 47 个组件族（`src/shaders/*`）、50 个 Community 父组件、111 条路由、164 条浏览结果 | GitHub tree 递归列表 + README |
| Pro/Beta | **源码不发布**；Pro 需 OAuth 登录 + 权益校验，用 `npx @designcodeio/threeui-cli add <name>` 拉取 | README「Pro source access」 |
| npm 包 | `@designcodeio/threeui@1.2.0`，解包体积 **54.7 MB**，仅 4 个版本，2026-08-21 首发 / 2026-09-01 最后更新 | registry.npmjs.org 元数据 |
| 运行时依赖 | `three128 = three@0.128.0`、`three165 = three@0.165.0` **两份 three 副本** | `package.json` dependencies |
| peer 依赖 | `react >=18 <20`、`three >=0.149 <1` | `package.json` peerDependencies |
| 组件实现形态 | 相当一部分是 **iframe 壳**：`SparkBadge.tsx`(1.4KB) 里 `sandbox="allow-scripts"` 加载 `spark-badge.html`(38KB)；`UplinkLoader` 用 `srcDoc` 注入整页 HTML | 读源码文件 |
| 资产许可 | 字体 Fragment Mono/Instrument Serif/Newsreader/Lexend/Onest 为 OFL 1.1（商用可）；**目录缩略图/预览视频不在 MIT 内**，走 threeui.com 远程 | `ASSET-LICENSES.md`、`FONT-LICENSES.md` |

组件族全名单（节选能看懂它家底的部分）：

- 纯着色器背景：`dot-matrix` `crt` `ribbon-field` `warp-field` `energy-orb` `orbital-sphere` `laser` `liquid-form` `condensation` `emerald-horizon` `semantic-bloom` `constellation-field` `portal-field` `belt-field`
- 交互控件：`circle-buttons` `rectangle-buttons` `shader-buttons` `skeuomorphic-toggle` `liquid-metal-button` `lumen-cta` `animated-top-dock`
- 数据感装饰：`structure-flow` `stream-convergence` `data-pixel-arc` `predictive-arc` `uplink-loader` `spark-badge` `text-path-studies` `typography-vortex`
- 装饰 3D 场景：`bookshelf` `globe` `koi-studies` `temple-night` `landscape` `japanese-tower` `sylva-living-world` `gallery` `sketchbook`
- 落地页模板：`landing-pages`（inner-green / meng-to-sketchbook / secret-pathways 三套，含字体、图片、`three.min.js` 运行时）

---

## 2. 与我们需求的对账（这是本次评估的核心）

我们 2026-10~11 已确定的方向是：**屏幕空间 DOM 悬浮层内核**（`src/web-frontend/src/overlay/`）+ 卡片注册表（gauge/kpi/table/entity/sop/reminder/alert/text）。
ThreeUI 与这套东西不在同一层面，逐条对账如下。

| 我们要的能力 | 现状（已自研） | ThreeUI 有没有 | 结论 |
| --- | --- | --- | --- |
| 世界坐标锚定 + 常像素清晰中文文字 | `project.ts` / `kernel.ts`（投影误差实测 0.000px） | ❌ 无任何锚定/投影能力 | 无替代，继续自研 |
| 数据卡片 8 种（仪表/表格/SOP/提醒/告警…） | `overlay/cards/*` + `cardRegistry.tsx` | ❌ 只有装饰性 badge/loader | 无替代 |
| 遮挡、去重叠、距离淡出 | `occlusion.ts` / `declutter.ts` | ❌ 无 | 无替代 |
| 展厅 4 空间顶部导航 | `ShowroomSpaceNav.tsx`（自研 tab） | ⚠️ `animated-top-dock` 是"玻璃拟态 dock"视觉参考 | 只借视觉/交互模型 |
| 巡检/点检表格、分页、页签 | 面板 surface 渲染 + 表格卡片 | ❌ 无 | 无替代 |
| 地面导引 chevron、虚拟围栏 | `sceneEffects/*`（InstancedMesh） | ❌ 无 | 无替代 |
| 加载态/空态 | AntD Skeleton + 自研骨架 | ⚠️ `uplink-loader` 是 HUD 风格"链路建立"动画 | 可借"语义 + 动效节奏" |
| 编辑器外壳（面板/属性/工具条） | AntD 5 + 自研工作台 | ❌ 完全不是编辑器 | 无替代 |
| **官网落地页视觉** | 自研多模板（3D 书本画廊等） | ✅ **三套完整落地页模板 + 玻璃控件 + 着色器背景** | **唯一可直接复用项** |
| 组件目录的产品形态 | 健康巡检插件市场（插件包 + 契约 + 自动发现） | ✅ 组件画廊 + 变体挑选 + 源码页 + **Pro 走 MCP 供 Agent 检索安装** | **形态可借鉴（做卡片模板市场）** |

一句话：**它对"数据"零能力，对"氛围"高能力。** 我们的缺口恰好在数据侧（已自研补齐），不在氛围侧（可作为官网加分项）。

---

## 3. 真正值得借鉴的四处（附落地位置与做法）

### 3.1 官网落地页模板（唯一"可直接搬"的资产）

- 位置：仓库 `src/shaders/landing-pages/` + `public/landing-pages/*-assets/`（含字体 woff2、图片、`three.min.js`）。
- 做法：**目录级拷贝**到 `src/web-frontend/src/pages/official/`（或独立 `docs/` 演示工程），按我们 `finalConfig` 模板机制注册为第 N 套模板；**不引入 npm 包**。
- 必做改造：① 中文排版与字重（ThreeUI 用 Lexend/Instrument Serif，标题字宽偏西文，中文需换思源/苹方并调整行高字距）；② 资源改本地路径（避免 threeui.com 远程依赖）；③ 移动端与 `prefers-reduced-motion` 降级；④ 首屏 WebGL 与官网首屏 3D 书本画廊**只能同时存在一个 WebGL 上下文**（见 §4 风险）。
- 收益：官网视觉档次直接上一档，成本是一套模板的适配时间，不动主应用。

### 3.2 `animated-top-dock` 的交互模型 → 展厅空间导航

- 它的价值不在玻璃粒子背景，而在 `topDockController.ts`（16KB）体现的 **dock 交互状态机**：hover 放大、磁吸位移、当前项高亮、整条 dock 的 `data-state` 切换。
- 落地点：`showroom/ShowroomSpaceNav.tsx`。当前是普通 AntD 式 tab，可升级为"底部/顶部 dock"：hover 时图标放大 + 名称展开（我们已有 `行走` badge / 进度 pill，正好是 dock 的右侧动作区）。
- 做法：**只读它的状态机思路，用我们的 CSS token 重写**（`twin-tokens.css` 一套变量），不搬 shader。预期 60~120 行 CSS + 少量 hover 状态即可。

### 3.3 `uplink-loader` 的加载语义 → 展厅首屏/模型加载

- 语义值得抄：分阶段文案（`SYS.LINK / 建立链路 / 同步坐标系 / 载入场景`）+ 确定性进度，比 AntD 转圈更能安抚"大模型要等 20s"的等待焦虑。
- 落地点：`ShowroomPage` 首帧、8M streaming splat 模型加载遮罩。
- 做法：纯 DOM + CSS 实现（我们是 overlay 内核，本就不缺这个能力），把它的"阶段化进度"文案结构搬过来；**不要 iframe**（iframe 会多开一个 WebGL 上下文且不可主题化）。

### 3.4 "组件目录 + 契约 + MCP" 的产品形态 → 我们的卡片模板市场

- ThreeUI Pro 的链路是：`需求 → AI Agent → 检索组件 → 安装源码 → 页面`，靠 MCP + 一份可校验的组件契约。
- 我们已有的同构能力：健康巡检的**插件包 + 契约校验 + 自动发现 + 插件市场**（含 `overlay_contract` 巡检项）。
- 可落地：把卡片类型/面板模板也做成"目录 + 契约（kind/字段/尺寸/绑定）+ 自动注册 + 巡检防漂移"，未来接 MCP 让 Agent 生成新卡片模板。**这是 ThreeUI 对我们最有长期价值的一点，而且不依赖它的代码。**

---

## 4. 明确不采纳的部分（含硬数字理由）

| 不采纳项 | 硬理由 |
| --- | --- |
| 把 `@designcodeio/threeui` 装成依赖 | 解包 **54.7 MB**，且强制拉 `three@0.128` + `three@0.165` 两份副本；我们已是 `three@0.180`，多实例 three 会带来 `instanceof`/`Object3D` 判断错乱与包体膨胀 |
| 在编辑器/展厅 Canvas 里用它的组件 | 多为 **iframe 壳**（`sandbox="allow-scripts"`）：无法共享 R3F 上下文/相机/主题，每实例独立 WebGL 上下文；展厅已跑 Spark 重型上下文，浏览器上下文档位有限，易触发上下文丢失 |
| 用它的 badge/按钮替换我们的数据卡片 | 装饰性、无数据绑定、无中文排版、无 `aria`/键盘可达；我们的卡片有 `tabIndex=0` + `aria` + 遮挡/去重叠，替换即**降级** |
| 把玻璃拟态控件混进 AntD 编辑器 | 破坏编辑器一致性与可访问性，且亮色工厂背景下对比度不足 |
| 用 Pro 组件 | 源码不发布，需 OAuth 权益，**不可审计、不可离线、不可二次分发**；商用交付不合规 |
| 使用 threeui.com 目录缩略图/视频 | 明确不在 MIT 内（`ASSET-LICENSES.md`） |

---

## 5. 若要试用的最小验证（可执行、可回退）

只做 §3.1 + §3.2，共两处，互不耦合：

1. **官网模板验证**：把 `inner-green` 一套（`landing-pages` + `*-assets`）拷进独立演示目录 → 静态起服务 → 量三件事：首屏 LCP、WebGL 上下文数（Chrome `chrome://gpu` 或 `renderer.info`）、移动端 375px 是否溢出。任一不达标即弃用该模板。
2. **空间导航验证**：在 `ShowroomSpaceNav` 加 dock 样式分支 → 用现成探针 `tests/verify_space_nav_ui.mjs` 回归（4 空间切换、`行走` badge、进度 pill 不回归）→ 视觉截图对比基线。
3. 探针通过则保留，不通过则 `git checkout` 回退，不影响 overlay 内核与展厅主链路。

---

## 6. 对既有技术路线的影响

**零影响。** 本文评估不改变 2026-10 已定的路线：

- 渲染：屏幕空间 DOM overlay 为主，CanvasTexture surface 为备（`panelMode=auto/surface/overlay`）。
- 运行时宿主：扩展现有 `ShowroomPage`，不新增业务表。
- 依赖：**新增 npm 依赖 = 0**（本评估结论也不增加）。

ThreeUI 只作为**视觉参考与官网素材来源**，不进入核心链路。

---

## 7. 一句话给决策者

> 想解决"操控不顺手、面板不上档次"，答案不是 ThreeUI，是我们已经落地的 overlay 内核 + 卡片注册表 + 空间导航继续打磨；
> ThreeUI 值得拿的是**官网三套模板**和**"目录 + 契约 + MCP"的组件市场形态**，两者都不需要把它变成我们的依赖。
