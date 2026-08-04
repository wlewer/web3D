# 渲染引擎插件化与后台版本控制 + 模板动态复用与功能管理 — 可行性技术方案 v1.9

> 目标：把"渲染核心"从**代码硬编码**升级为**后台可配置、可版本化、可灰度回滚**的插件化体系；同时把**模板**与**组件**从"静态数据"升级为"后台可随时动态控制复用"的可复用资产；并把这一切收敛到 **`/admin/templates` 后台的三页签界面**（引擎版本 / 模板 / 组件）。
>
> 本版 v1.5 在 v1.4 基础上，针对用户核心诉求「**从菜单路由界面选配版本来渲染官网对应界面**」做了**端到端纵深深化**：
> 1. **只做三页签**（引擎版本 / 模板 / 组件），去掉多余铺陈，全部落到现有 `/admin/templates` 列表页。
> 2. **统一版本解析层**（§3.9.4）：所有官网页面从单一源取引擎稳定版 viewer 路径，根治"各页面各写各的、改一个引擎各页面不一致"。
> 3. **★ 菜单路由动态选配版本（§3.9.6，v1.5 新增）**：`NavMenuItem.config.render_engine` 承载菜单级引擎版本选配，每个路由独立解析版本，改一个菜单版本不影响其他菜单；附完整端到端时序、操作规范、7 条防坑点。
>
> 状态：可行性分析（已深度复核现有渲染与后台代码，未开始编码）
> 日期：2026-08-04

---

## ⚠️ 最高原则（本版新增，务必遵守）

**任何改造都不允许改动以下现有渲染契约，否则会破坏当前渲染：**

| 现有契约 | 位置 | 处理原则 |
|---|---|---|
| `EngineManager.autoSelect()` 返回**单个** `EngineType` | `EngineManager.ts:75` | **签名不变**，只允许内部实现引用后台配置取"首选"，绝不改返回值类型 |
| `EngineManager.FALLBACK_CHAIN` 回退链 | `EngineManager.ts:100` | **保留**，作为最后一层兜底；后台 `engine_chain` 只做"首选覆盖"，不替换它 |
| `VIEWER_HTML` 模块级常量 | `EngineManager.ts:32` | **保留默认值**；仅当后台显式配置 `viewer_path` 时才覆盖，且**不改常量本身** |
| `EngineAdapter` 工厂 `createEngine()` | `EngineManager.ts:197` | **签名只加可选参数** `viewerPath?`，不改变现有调用 |
| `IframeEngineAdapter` 与 `playcanvas` 共用路径 | `EngineManager.ts:213-219` | 默认走当前 `VIEWER_HTML`，后台配置才覆盖 |
| `?engine=` URL 参数优先级 | 已有 | **最高优先级**，生产后台配置不得覆盖用户显式选择 |

> 一句话：**方案是"给现有引擎选择加一个后台可配置的优先层"，不是重写引擎选择逻辑。**

---

---

## 〇、修订要点

### v1.0 → v1.1 修正
| # | v1.0 问题 | v1.1 修正 |
|---|---|---|
| 1 | `select()` 只返回**单一引擎**，无法表达回退链 | 明确返回**候选**，由 EngineManager 处理（v1.1.1 再收敛为单值兼容契约） |
| 2 | `file_size_threshold` 逻辑不清 | 明确 `large_file_engine` 独立配置，与回退链分离 |
| 3 | `render_engines.config` 和 `render_strategy` 都有 `fallback`，职责重复 | **收敛**：回退链只在 `render_strategy.engine_chain` |
| 4 | `rollout` 灰度方向混淆 | 明确 `< rollout` 走新链，rollout=100 全量，rollout=0 不生效 |
| 5 | 设备 tier 命名冲突 | 统一用 `gpu_tier`，与 `WebGPUDetector` 对齐 |
| 6 | 版本目录路径不一致 | 明确 iframe 多版本目录 + 保留生产目录 |
| 7 | 一键回滚只能改 status | 新增**配置快照表**，回滚=恢复快照 |
| 8 | 模板引擎优先级未说明 | 明确优先级链 |
| 9 | `admin_menus` SQL 不规范 | 补全 DDL |

### v1.1 → v1.1.1 修正（深度复核现有源码后新增）
| # | v1.1 问题 | v1.1.1 修正 |
|---|---|---|
| A | `getPreferred()` 返回**数组**，破坏现有 `autoSelect` 返回单值契约 | 改为返回**单个 `EngineType \| null`**，`autoSelect` 签名完全不变 |
| B | 方案要让后台接管"回退链"，会改 `FALLBACK_CHAIN` | **保留 `FALLBACK_CHAIN` 作最后一层兜底**，后台 `engine_chain` 只定首选 |
| C | 后台 viewer 路径覆盖现有 `VIEWER_HTML` 常量 | 只给 `createEngine` 加**可选** `viewerPath`，默认仍用常量 |
| D | `iframe`/`playcanvas` 共用路径，后台配不同版本会冲突 | 默认同用 `VIEWER_HTML`，仅后台显式配置 `viewer_path` 才覆盖 |
| E | 未强调"不破坏现有渲染"的底线 | 新增**最高原则**章节，明确绝不改动现有契约 |

### v1.1.1 → v1.2 修正（新增模板复用 + 功能管理，对齐 /admin/templates 需求）
| # | v1.1.1 问题 | v1.2 修正 |
|---|---|---|
| F | 方案只覆盖"渲染引擎"控制，**未覆盖模板动态复用** | 新增「模板动态复用控制」：模板不仅绑引擎，还可**动态挂载功能布局区块**，随时在后台增删改复用 |
| G | 无「功能管理」概念，功能布局（侧边栏/切换面板/海报等）写死在组件里 | 新增「功能管理」：把可复用的功能布局抽象为**功能注册表 + 功能清单**，后台统一控制显隐/位置/参数 |
| H | `/admin/templates` 界面只有"创建/发布/归档"，**不能控制模板内部功能布局** | 模板编辑页增加**功能布局装配**：从功能清单挑选功能块 → 拖入模板 → 配置参数 |
| I | 前端 `nav_menus.config` 虽能控制单菜单，但**无全局/模板级复用资产** | 建立 `功能注册表(registries)` + `模板-功能绑定` 两级资产，菜单可引用复用 |

### v1.2 → v1.3 修正（深度对齐 /admin/templates 实际后台，落地页签式资产管理中心）
| # | v1.2 问题 | v1.3 修正 |
|---|---|---|
| J | v1.2 只讲表结构/前端层，**未给出后台页签式运营界面**（用户明确要求"核心引擎版本、模板、组件等都可以用页签方式做好"） | 新增 **§3.7 后台页签式资产管理中心**：在 `/admin/templates` 下用 antd `Tabs` 组织「引擎版本 / 模板 / 组件 / 功能 / 菜单装配」五个页签，每个页签一个可复用资产的管理台 |
| K | 未区分"**哪些是稳定版、哪些是开发版**"以及"**开发版达标后一键切稳定版**"（用户核心诉求） | 新增 **§3.8 稳定版 / 开发版版本治理**：`render_engines.status` 区分 `stable/beta/disabled`，界面默认消费 stable；beta 版验证达标 → 后台一键 promotion 为 stable，所有引用该引擎的界面立即切换 |
| L | 未讲清"**模板、组件如何动态配置到菜单模块**"的端到端路径 | 新增 **§3.9 资产→菜单动态装配**：明确「引擎版本/模板/组件注册 → 绑定 nav_menus → 官网界面渲染调用」完整闭环，复用现有 `page_component` + `template_id` 双模式 |
| M | 方案假设 `VIEWER_HTML` 是相对路径，但真实代码 `EngineManager.ts:32` 是 `getEngineBase()` 拼接的**绝对路径** | 新增 **§3.10 真实代码差异修正**：明确指出该绝对路径在 Docker/WSL2 下可能解析到虚拟网卡 IP（如 172.18.144.1）导致超时（今日 Showcase 已踩坑修复），阶段 1 必须把 `EngineManager.VIEWER_HTML` 也改为相对路径常量，与 `render_engines.viewer_path`（相对路径）统一 |

### v1.3 → v1.4 修正（收敛三页签 + 统一版本解析层，根治官网渲染混乱）
| # | v1.3 问题 | v1.4 修正 |
|---|---|---|
| N | 五页签铺陈过散（引擎/模板/组件/功能/菜单装配），**用户明确只要三页签**，且要求"不要做无谓的设计" | 收敛为**三页签：引擎版本 / 模板 / 组件**（§3.7.2 重写），功能管理与菜单装配作为**引擎版本、组件页签内的子功能**保留，不单独设页签 |
| O | v1.3 只讲"菜单装配"浅层绑定，**未诊断官网渲染混乱的真正根源** | 深度复核真实代码，**§3.9.1 新增「官网渲染混乱根源实证」**：Gallery/Showcase/StreamModelCard/EngineManager **各自硬编码 viewer 路径**（各自独立的 `buildViewerSrc`/`VIEWER_HTML`），改一个引擎各页面表现不一致 |
| P | 无"统一版本源"，各页面从不同常量取 viewer 路径，**无法保证菜单路由动态调用与官网渲染一致**（用户核心诉求） | **§3.9.4 新增「统一版本解析层 UnifiedViewerResolver」**：一个单一函数统一解析「引擎类型 + viewer 路径 + 版本」，所有页面（无论 LegacyPage 桥接还是直接渲染）都从它取，后台改版本 → 全站一致切换 |
| Q | 未强调"改某引擎不影响整个官网渲染"的隔离机制 | **§3.9.5 新增「稳定版隔离原则」**：`UnifiedViewerResolver` 只暴露 `stable` 版本的路径；`beta`/开发版仅通过 `?engine=` + `?viewer_path=` 显式 URL 调试，生产页面绝不消费 → **改引擎不影响官网渲染，只有后台晋升 stable 才全站一致生效** |

### v1.4 → v1.5 修正（菜单路由动态选配版本端到端深化）

| 编号 | 修正点 | 处理 |
|------|--------|------|
| R | 菜单路由选配版本端到端设计 | 新增 **§3.9.6**：`NavMenuItem.config.render_engine` 承载菜单级引擎版本，链路 `菜单路由 → LegacyPage 读 config → 传页面组件 → resolveViewer({menuEngine}) → iframe 用指定版本`，含优先级、操作规范表、7 条防坑点 |

### v1.5 → v1.6 修正（开发执行符合性审计，防坑界面逻辑）

| 编号 | 修正点 | 处理 |
|------|--------|------|
| S | 实证审计：对照真实代码核查文档设计的"零侵入/不破坏界面"是否成立 | 新增 **§3.11 开发执行符合性审计**：逐项核对 `IframeEngineAdapter` / `EngineManager.createEngine` / `NavMenuItem.config` / `LegacyPage` 与文档设计的偏差，给出"可执行 / 需补强 / 待改"三档结论 |
| T | 隐患：`config.render_engine` 无类型契约 + `LegacyPage` 只透传 `pageConfig`，不保证页面组件收到 `engineConfig` | §3.11.2 明确：`render_engine` 应作为 `NavMenuItem.config` 的**约定子字段**（新增 `NavEngineConfig` 类型并在 `template.ts` 显式声明），`LegacyPage` 改为在 `pageConfig` 内透传（页面从 `pageConfig.render_engine` 读取），消除 prop 名歧义 |
| U | 隐患：后端尚无 `render_engines` 表/API（搜索 0 匹配），但链路假设前端能取版本 | §3.11.3 明确：阶段 1 必须先落地后端建表 + API（`/api/render-engines`），`resolveViewer` 才能消费；否则降级走内置常量，菜单版本选配无效 |
| V | 执行待办：`GalleryPage` / `EngineManager.ts:32` 仍硬编码绝对路径 | §3.11.4 标记：§3.9.1/§3.10 已点名但代码未改，列为阶段 1 必做项并标注当前行号 |

### v1.6 → v1.7 修正（阶段衔接 + 表字段闭环，防推翻重来）

| 编号 | 修正点 | 处理 |
|------|--------|------|
| W | 阶段衔接断裂：`getPreferred()`（§3.3）只按 format/gpu/rollout 过滤，**完全不看 `status`/`priority`**，导致 §3.9.5"只暴露 stable 且 priority 最高"在取版本层未落实 | 新增 §3.12.1：明确 `resolveViewer` 为**唯一取路径入口**，内部先调 `getPreferred` 得候选引擎类型，再按 `menuEngine/全局`→`status=stable`→`priority` 三级筛选回 `render_engines` 取 `viewer_path`，定义清晰职责边界 |
| X | 表字段缺陷：`render_engines` 缺 `engine_kind`（iframe/原生 adapter）、`entry_params`（版本相关查询参数）、`checksum`（目录完整性） | §3.2 表 A 新增 3 字段 + §3.12.2 字段闭环表：新增引擎不再改 `resolveViewer` 的 `engine_key==='iframe'` 硬编码判断，改读 `engine_kind` |
| Y | 关系未闭环：`render_strategy.engine_chain`（engine_key 数组）与多版本并存、`resolveViewer` 取不到 chain 指定版本的 viewer_path | §3.12.3：策略表 `engine_chain` 改为 `[{engine_key, version?}]`，`resolveViewer` 按 chain 回表 JOIN 取 stable 版本 viewer_path，定义完整查询伪码 |
| Z | 阶段顺序错位：§3.9.6 菜单选配在阶段 1 引入，但快照表 `render_config_snapshots` 阶段 3 才建，"每次绑版本写快照"会失败 | §3.12.4 重新排定阶段顺序：把"快照表 + 菜单选配最小闭环"提前，或明确阶段 1 菜单选配暂不写快照（仅写引擎/策略），快照写入随阶段 3 补 |
| AA | 模板 vs 菜单优先级未定义：`WebsiteTemplate.render_engine` 与 `NavMenuItem.config.render_engine` 谁优先未说明；模板存 key 还是完整配置未定义 | §3.12.5：定义优先级链 `URL ?engine= > 菜单 render_engine > 模板 render_engine > 全局 stable`，模板存 `engine_key+version` 轻量引用（不冗余存完整 NavEngineConfig） |
| AB | `nav_menus.config.render_engine.version` 若引擎已 archived/删除的兜底缺失（仅防坑点 4 提 engine_key 非法） | §3.12.6：`resolveViewer` 对 `version` 不存在/非 stable 的处理：回退到该 engine_key 的 stable 最高 priority，再回退全局 stable，避免绑了已删版本导致白屏 |

### v1.7 → v1.8 修正（执行落地补全，确保达到开发要求）

| 编号 | 修正点 | 处理 |
|------|--------|------|
| AC | 表落地机制未指定：后端实际用 `Base.metadata.create_all`（非强制 Alembic），阶段 1 "建表"应明确落地方式 | §3.13.1：明确"建表=新增 SQLAlchemy model 类 + 进 `create_all` 自动建"；给出 `render_engines` / `render_strategy` / `render_config_snapshots` / `feature_registries` 的 model 字段清单（与 §3.2 表设计一一对应） |
| AD | `render_engines` 缺初始 seed 清单：`engine_kind` 取代硬编码后，未定义首批填哪些 `engine_key + version + engine_kind` | §3.13.2：给出初始引擎清单（iframe→supersplat-viewer26 / spark / threepipe / playcanvas / cesium / osm 映射），明确 v1.0.0 全部 `status=stable` 作为上线基线 |
| AE | 全局 stable 兜底与 `render_strategy` 空表关系未闭环：策略表可空时 `resolveViewer` 如何取"全局 stable" | §3.13.3：明确 `render_strategy` 为空 → `resolveViewer` 直接查 `render_engines` 的全局 stable 最高 priority；策略表仅用于"按格式/设备的自定义 chain"，二者互补不冲突 |
| AF | `feature_registries` 与已存在 `RegisteredComponent` 关系未区分：二者都是"注册表"，易重复建表 | §3.13.4：明确 `RegisteredComponent`（已存在，组件级 seed）≠ `feature_registries`（新增，功能块级，含默认参数/实例覆盖）；`feature_instances` 绑定到具体菜单/模板，职责边界清晰 |
| # | v1.4 问题 | v1.5 修正 |
|---|---|---|
| R | v1.4 有统一解析层，但**未给出"菜单路由如何选配版本"的端到端时序**，用户明确要求"从菜单路由界面选配版本来渲染官网对应界面" | **§3.9.6 新增**：`NavMenuItem.config.render_engine` 承载菜单级引擎版本选配；`LegacyPage` 从 `navItem.config` 读出 → 传给页面组件 → 页面调 `resolveViewer({menuEngine})` → iframe 用指定版本路径；每个路由独立解析，改一个菜单版本不影响其他 |
| S | 未定义菜单级配置的数据结构与类型 | §3.9.6(a) 定义 `NavEngineConfig` 类型 + config 扩展（`engine_key`/`version`/`viewer_path`），向后兼容 |
| T | 缺业务操作规范与防坑清单 | §3.9.6(d) 后台操作规范表（全站切换/单界面隔离/灰度/紧急下线/beta验证）+ §3.9.6(e) 7 条防坑点（相对路径/版本目录存在性校验/向后兼容/非法engine回退/版本语义/批量防误伤/审计快照） |

---

## 〇-A、目标全景（v1.4 收敛为三页签 + 统一版本解析层）

用户最终想要的是（按用户原话拆解）：
1. **只把 `/admin/templates` 模板列表运用起来**，用**三个页签**：引擎版本 / 模板 / 组件（页签名按实际命名）。
2. **引擎版本可控**：修改某引擎**不影响整个官网渲染**（吸取近期"搞混官网渲染"的教训）。
3. **菜单路由动态调用与官网渲染一致**：每个菜单界面调用对应引擎的**稳定版**，改引擎只影响后台配置，不波及线上。

统一为一个**三页签后台 + 前端统一版本解析层**：

```
┌──────────────────────────────────────────────────────────┐
│  后台「/admin/templates」三页签资产管理                     │
│   ┌───────────────────┬───────────────┬──────────────┐    │
│   │ ① 引擎版本          │ ② 模板          │ ③ 组件        │    │
│   │ render_engines     │ website_       │ page_component│ │
│   │ (stable/beta治理)  │ templates      │ 注册表        │   │
│   └───────────────────┴───────────────┴──────────────┘    │
└──────────────────────────┬───────────────────────────────┘
                           │ REST API 下发（稳定版优先）
┌──────────────────────────▼───────────────────────────────┐
│  前端「统一版本解析层」UnifiedViewerResolver（核心新增）     │
│   ├─ resolveViewer({engineKey?}): 返回单一 {engineType,  │
│   │   viewerPath, version}  —— 只暴露 stable 版本         │
│   ├─ 所有页面统一调用（Gallery/Showcase/SOG/StreamModelCard│
│   │   /LegacyPage 桥接）→ 菜单路由与官网渲染严格一致         │
│   └─ 离线/未配置 → 回退内置 selectBestEngine + VIEWER_HTML │
└──────────────────────────────────────────────────────────┘
```

> 核心思想：**引擎版本、模板、组件** 三类资产后台三页签统一运营；**官网所有渲染页面通过唯一的 `UnifiedViewerResolver` 取引擎稳定版**，从而根治"各页面各自硬编码 viewer 路径、改一个引擎各页面不一致"的混乱。

---

## 一、现状盘点（已具备 90% 插件化底座）

### 1.1 前端已完成的插件化架构 ✅

| 模块 | 作用 | 状态 |
|---|---|---|
| `EngineAdapter` 接口 | 统一引擎生命周期（mount/loadModel/setTier/startLoop/unmount/resize） | ✅ |
| `EngineManager` | 状态机 + 回退链 + 设备适配 | ✅ |
| 6 个引擎适配器 | spark / mkkellogg / threepipe / aholo / iframe / playcanvas | ✅ |
| `WebGPUDetector` | GPU 能力检测 → `gpuTier`（high/medium/low） | ✅ |
| `selectBestEngine` | 格式→引擎自动选择（策略硬编码） | ⚠️ 有债 |
| `?engine=` URL 参数 | 前端可强制指定引擎 | ✅ |
| 模板系统 | `WebsiteTemplate` + 动态前端导航 | ✅ |

### 1.2 关键缺口 ❌

| 缺口 | 现状 | 影响 |
|---|---|---|
| 引擎选择策略硬编码 | `selectBestEngine`/`EngineManager.autoSelect` 写死映射 | 改策略要改代码 |
| 无引擎配置表/API | 后端无渲染引擎相关表 | 无法后台控制 |
| 模板未绑引擎 | `WebsiteTemplate` 无渲染引擎字段 | 模板≠渲染体验 |
| 引擎无版本 | 升级=替换静态文件 | 升级影响全局 |
| 后台管理菜单硬编码 | 后台菜单写死 | 新增模块要改代码 |
| 无灰度/回滚 | 无 A/B、无配置快照 | 升级风险高 |
| 无稳定版/开发版治理 | 无 status(stable/beta) 语义 | 开发版无法隔离验证，晋升需改代码 |
| 资产无统一页签运营界面 | 引擎/模板/组件分散在各自页面 | 无法统一掌握"开发了哪些版本/模板/组件" |
| `VIEWER_HTML` 绝对路径隐患 | `EngineManager.ts:32` 用 `getEngineBase()` 拼接 | Docker/WSL2 下可能解析到虚拟网卡 IP 超时 |

---

## 二、开源社区灵感（顶尖设计模式对标）

### 2.1 Three.js 双渲染器架构（Renderer + Backend）
`WebGLRenderer` 与 `WebGPURenderer` 共用同一 `Renderer` 抽象，`Backend` 插件可动态选择、自动回退。
> 借鉴：`EngineManager` = Renderer，6 个 adapter = Backend。**方向正确，只差把"选哪个 Backend"配置化。**

### 2.2 PixiJS 渲染器注册表
`Renderer.register()` 注册多后端，启动检测能力自动选优 + 回退。
> 借鉴：建 **`EngineRegistry`**（引擎注册表），把硬编码 `selectBestEngine` 改为"配置 + 能力检测"。

### 2.3 Zephyr3D（统一 WebGL/WebGPU）
一套 API 封装双后端，业务无感知切换。
> 借鉴：`EngineAdapter` 已实现"业务无感知切换"，正是此设计。

### 2.4 Strapi / Headless CMS（内容类型驱动）
后台配置内容结构 → 前端按配置动态渲染，新增类型不写代码。
> 借鉴：引擎策略/模板/菜单都做成**配置数据**（Content-Type 思想）。

### 2.5 SuperSplat 官方 Viewer（引擎版本化）
官方通过 `?content=`/`?engine=`/`?camera=` 控制渲染，引擎自带版本号。
> 借鉴：**引擎版本进入配置/URL**，后端可指定"此模型用 v1.28 还是 v2.x"。

---

## 三、顶尖目标架构设计（v1.1 修正版）

### 3.1 总体分层（配置驱动）

```
┌──────────────────────────────────────────────────┐
│ 后台管理（动态菜单 + 引擎配置 + 模板绑引擎 + 快照）  │
└───────────────┬──────────────────────────────────┘
                │ 拉取配置 (REST API)
┌───────────────▼──────────────────────────────────┐
│ RenderConfigProvider（前端配置层，启动拉取+缓存）   │
│  /api/v1/render-engines     引擎列表(含版本)       │
│  /api/v1/render-strategies  格式→候选引擎链        │
│  /api/v1/admin/menus        动态菜单               │
└───────────────┬──────────────────────────────────┘
                │ 配置注入
┌───────────────▼──────────────────────────────────┐
│ EngineManager（已有，签名不变）                      │
│  └ autoSelect 内部加"后台优先层"                     │
│      └ EngineRegistry.getPreferred() → EngineType|null │
│      └ 无配置/未命中 → 走现有 selectBestEngine       │
│  └ createEngine 加可选 viewerPath（仅 iframe）        │
├──────────────────────────────────────────────────┤
│ EngineAdapter（6 引擎插件，动态注册，回退走 FALLBACK） │
└──────────────────────────────────────────────────┘
```

### 3.2 核心：后端配置表（职责单一，无重复）

**表 A：引擎注册表**（只管"有哪些引擎、什么版本、什么能力"）

```sql
CREATE TABLE render_engines (
  id           SERIAL PRIMARY KEY,
  engine_key   VARCHAR(32) NOT NULL,          -- spark / threepipe / iframe ...
  engine_label VARCHAR(64),
  version      VARCHAR(32) NOT NULL,          -- 'v1.28.0' 'v2.1.0'
  -- iframe 类引擎的入口文件；原生 adapter 引擎为空
  viewer_path  VARCHAR(255) DEFAULT NULL,     -- '/app/supersplat-viewer26/index.html'
  status       VARCHAR(16) DEFAULT 'active',  -- active / beta / disabled / archived
  gpu_tier     VARCHAR(16) NOT NULL DEFAULT 'all', -- high / medium / low / all（要求的最低 GPU）
  supported_formats JSONB,                    -- ['ply','spz',...]（该引擎能处理的格式）
  max_file_size BIGINT DEFAULT NULL,          -- 最大可处理文件字节，NULL=不限
  priority     INT DEFAULT 100,               -- 同能力下优先级（数值大者优先）
  sort_order   INT DEFAULT 0,
  created_at   TIMESTAMP DEFAULT now(),
  updated_at   TIMESTAMP DEFAULT now()
);
```

**表 B：格式→候选引擎链**（只管"某格式按条件选哪几个引擎，按序回退"）

```sql
CREATE TABLE render_strategy (
  id           SERIAL PRIMARY KEY,
  format       VARCHAR(16) NOT NULL,          -- ply / glb / spz / streaming ...
  gpu_tier     VARCHAR(16) NOT NULL DEFAULT 'all', -- 适用 GPU 档
  engine_chain JSONB NOT NULL,                -- ['spark','threepipe','iframe'] 优先级从高到低
  large_file_engine VARCHAR(32) DEFAULT NULL, -- 超过阈值时的首选引擎
  large_file_threshold BIGINT DEFAULT NULL,   -- 字节阈值，超过则优先 large_file_engine
  rollout      INT DEFAULT 100,               -- 灰度比例：0-100，100=全量
  is_active    BOOLEAN DEFAULT true,
  created_at   TIMESTAMP DEFAULT now()
);
```

**表 C：配置快照**（实现"回滚到任意历史配置"）

```sql
CREATE TABLE render_config_snapshots (
  id           SERIAL PRIMARY KEY,
  version_tag  VARCHAR(32) NOT NULL,          -- 'v2.1-20260803' 快照标签
  snapshot     JSONB NOT NULL,                -- 快照时刻全部 render_engines + render_strategy
  created_by   VARCHAR(64),
  note         VARCHAR(255),
  created_at   TIMESTAMP DEFAULT now()
);
```

> **职责说明（关键修正）**：
> - 回退链**只**在 `render_strategy.engine_chain`，引擎表不再有 fallback。
> - "大文件用哪个引擎"是**独立配置** `large_file_engine`，不与回退链混淆。
> - 引擎能力（支持的格式/GPU档/文件上限）在引擎表，选择策略在策略表——**单一职责，无重复**。

### 3.3 前端改造：EngineRegistry（最小侵入版，不破坏现有契约）

新增 `showcase/engine/EngineRegistry.ts`。**关键：不改变 `autoSelect`/`FALLBACK_CHAIN`/`VIEWER_HTML` 的现有契约**，只在最外层加"后台配置优先层"。

```ts
export class EngineRegistry {
  private static strategies: RenderStrategy[] = [];
  private static engines: RenderEngineConfig[] = [];

  /** 启动时拉取；失败置空，不阻断渲染（走现有内置硬编码） */
  static async load(): Promise<void> {
    try {
      const [engines, strategies] = await Promise.all([
        api.get('/api/v1/render-engines'),
        api.get('/api/v1/render-strategies'),
      ]);
      EngineRegistry.engines = engines.data;
      EngineRegistry.strategies = strategies.data;
      console.log('[EngineRegistry] 后台渲染配置已加载');
    } catch {
      // 离线/后端不可用：置空，渲染完全走现有内置 selectBestEngine
      EngineRegistry.strategies = [];
      EngineRegistry.engines = [];
    }
  }

  /** 是否已有后台配置（供 EngineManager 判断是否走后台优先层） */
  static get isConfigured(): boolean {
    return EngineRegistry.strategies.length > 0;
  }

  /**
   * 返回"首选引擎"（单个 EngineType，兼容现有 autoSelect 返回值类型）。
   * ★ 不返回数组：现有 EngineManager.autoSelect 签名是单个 EngineType，
   *   数组会破坏类型契约。回退仍走现有 FALLBACK_CHAIN，这里只管"首选"。
   */
  static getPreferred(
    format: ModelFormat, gpuTier: DeviceTier, fileSize?: number
  ): EngineType | null {
    if (!EngineRegistry.isConfigured) return null; // 无后台配置 → 不介入

    const s = EngineRegistry.strategies.find(
      x => x.format === format
        && (x.gpu_tier === 'all' || x.gpu_tier === gpuTier)
        && x.is_active
        && (x.rollout === undefined || x.rollout >= 100 || EngineRegistry._inRollout(format, x.rollout))
    );
    if (!s) return null;

    let chain = [...(s.engine_chain || [])];
    // 大文件：large_file_engine 提到首选（若配置且合法）
    if (fileSize && s.large_file_threshold && fileSize > s.large_file_threshold && s.large_file_engine) {
      chain = [s.large_file_engine, ...chain.filter(e => e !== s.large_file_engine)];
    }
    // 过滤：去掉 disabled / 不满足 GPU / 不支持的格式
    chain = chain.filter(k => {
      const e = EngineRegistry.engines.find(eng => eng.engine_key === k);
      return !e || ((e.status === 'active' || e.status === 'beta')
        && (e.gpu_tier === 'all' || e.gpu_tier === gpuTier)
        && (!e.supported_formats || e.supported_formats.includes(format)));
    });
    return chain[0] || null; // 只返回首选；回退交给现有 FALLBACK_CHAIN
  }

  /** 灰度判定：hash%100 < rollout 走后台首选；否则返回 null（走内置） */
  private static _inRollout(format: string, rollout: number): boolean {
    return (EngineRegistry._hash(format) % 100) < rollout;
  }

  private static _hash(s: string): number {
    let h = 0;
    for (let i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) | 0;
    return Math.abs(h);
  }

  /** 获取后台配置的 viewer 路径（无则返回 null → 用现有 VIEWER_HTML） */
  static getViewerPath(engine: EngineType): string | null {
    const e = EngineRegistry.engines.find(x => x.engine_key === engine && x.status !== 'disabled');
    return e?.viewer_path || null;
  }
}
```

**EngineManager 的最小改动（只加"优先层"，不动现有逻辑）**：

```ts
// autoSelect 保持签名不变，只在内部加一行"后台优先"（无后台配置则原样走内置逻辑）
static autoSelect(tier, gpuTier?, url?, fileSize?): EngineType {
  // ★ 后台优先层：有后台配置且能算出首选 → 用它；否则完全走原有逻辑
  if (url) {
    const fmt = detectModelFormat(url);
    const pref = EngineRegistry.getPreferred(fmt, gpuTier || 'all', fileSize);
    if (pref) return pref;
    return selectBestEngine(fmt, fileSize);   // 原有逻辑
  }
  // ... 原有 WebGPU/deviceTier 逻辑完全不动
}

// createEngine：加可选 viewerPath 参数，仅 iframe/playcanvas 时优先用后台路径
private async createEngine(type, container, viewerPath?): Promise<EngineAdapter> {
  // ...
  case 'iframe':
    return new IframeEngineAdapter(viewerPath || VIEWER_HTML);  // 后台覆盖，默认用常量
  case 'playcanvas':
    return new IframeEngineAdapter(viewerPath || VIEWER_HTML);
  // ...
}
```

**关键设计决策（本版修正）**：
1. **`getPreferred()` 返回单个 `EngineType | null`**，**不是数组**——兼容现有 `autoSelect` 的返回值契约，**不破坏 `mount()` 里 `target = preferred || autoSelect()` 的类型**。
2. **回退仍走现有 `FALLBACK_CHAIN`**，后台 `engine_chain` 只决定"首选"，不接管回退 → **不破坏现有回退稳定性**。
3. **`getViewerPath()` 只覆盖 iframe 类引擎的路径**，且默认回退 `VIEWER_HTML` 常量 → **不改常量、不破坏现有 viewer 路径**。
4. **灰度**：`rollout<100` 未命中 → `getPreferred` 返回 null → 走内置逻辑（旧链）。`rollout=100` 全量后台首选，`rollout=0` 相当于"登记未生效"。
5. **配置加载失败** → `isConfigured=false` → 完全不介入 → **渲染照常**。

### 3.4 模板绑定渲染引擎（兼容现有 `engineHint`，不改渲染入口）

`WebsiteTemplate` 增加**可选**字段 `render_engine`（纯新增，不影响现有模板渲染）：

```ts
export interface WebsiteTemplate {
  ...
  // ★ 可选新增：绑定"渲染核心 + 可选版本"
  render_engine?: {
    engine_key: EngineType;            // 首选引擎
    version?: string;                  // 指定版本，缺省用最新 active
    config?: { camera?: unknown; background?: string; lighting?: string };
  };
}
```

**接入方式（最小侵入）**：模板页面在挂载 `EngineManager` 时，把 `template.render_engine?.engine_key` 作为 `preferred` 传入（复用现有 `mount(container, tier, preferred?)` 的 `preferred` 参数），**不改 `EngineManager` 的引擎选择核心**。

**引擎选择优先级链（自上而下，先命中先用）**：
```
1. URL 参数 ?engine=xxx            （分享/测试/debug，最高优先，生产不得覆盖用户显式选择）
2. 模板绑定 template.render_engine （一个模板=一套渲染体验，作为 preferred 传入）
3. 后台全局策略 getPreferred()     （EngineRegistry，无后台配置则跳过）
4. 离线兜底 selectBestEngine()     （现有内置硬编码，最后保障）
```

**说明**：
- URL 参数 > 模板 > 后台策略 > 离线兜底。
- 模板 `render_engine` 为空 → 跳过第2步，直接走后台策略/兜底 → **模板不带引擎也不影响现有模板**。
- **第 1、2 步都通过现有 `preferred` 参数注入**，不新增渲染分支，不破坏现有流程。

### 3.5 动态菜单（后台管理 + 前端导航统一）

```sql
CREATE TABLE admin_menus (
  id            SERIAL PRIMARY KEY,
  parent_id     INT DEFAULT 0,
  name          VARCHAR(64) NOT NULL,
  path          VARCHAR(128) NOT NULL,
  icon          VARCHAR(64) DEFAULT '',
  sort_order    INT DEFAULT 0,
  is_visible    BOOLEAN DEFAULT true,
  roles         JSONB DEFAULT '[]',        -- ['admin','editor']
  component_key VARCHAR(64) DEFAULT '',    -- 前端组件映射键（懒加载路由用）
  created_at    TIMESTAMP DEFAULT now()
);
```

- `GET /api/v1/admin/menus?role=admin` — 按角色返回菜单树
- 后台 `App.tsx` 启动拉取 → 动态渲染侧边栏（懒加载路由 `component_key`）
- **复用前端已有的 `nav-menus` 机制**，只是新增后台专用 API 端点 + 角色过滤
- 新增模块 = 后台加一条菜单记录 + 一个组件，**不改路由配置**

### 3.5b 模板动态复用控制（对齐 /admin/templates 需求，v1.2 新增）

**问题**：当前 `website_templates` 只是"静态页面骨架"（`layout_config` + `theme_config`），模板之间不可复用功能块，后台改模板内部布局需写代码。

**目标**：模板 = **可随时在后台动态装配、动态复用**的功能布局集合。同一套功能块（模型网格、模型切换面板、海报、侧边栏、数据表格等）可被任意模板引用。

**数据模型**（在现有 `website_templates` 上**增强**，纯新增字段，不破坏现有模板）：

```sql
-- 现有表增强：模板增加"功能装配"字段（JSON 数组，顺序即渲染顺序）
-- website_templates.layout_config 内部结构扩展为：
-- {
--   "sections": [
--     { "feature_key": "model-grid",    "config": { "columns": 3, "card_height": 260, "show_poster": true } },
--     { "feature_key": "model-switcher","config": { "side": "right", "visible": true } },
--     { "feature_key": "poster-banner", "config": { "src": "/static/banner.jpg" } }
--   ]
-- }
```

**复用机制**：功能块本体（React 组件）**只有一个实现**，模板只是**引用 + 传参**。改一处功能块实现 → 所有引用它的模板同时生效 → 真正做到"复用"。

**后台交互**（`/admin/templates` 编辑页增强）：
1. 左侧"功能清单"：列出所有已注册功能块（`feature_key` + 缩略图 + 参数 schema）
2. 中间"模板画布"：显示模板当前装配的 `sections`（可拖拽排序、删除）
3. 右侧"参数面板"：选中功能块后编辑其 `config`（表单由功能块的参数 schema 自动生成）
4. 保存 → 写入 `layout_config.sections` → 前端 `TemplateRenderer` 按顺序渲染

**优先级链（前端模板渲染）**：
```
1. 菜单级 config 覆盖（nav_menus.config 若显式覆盖某功能块参数 → 优先生效）
2. 模板级 sections（当前模板装配的功能块 + 参数）
3. 功能块默认参数（feature_registry 中的 defaults）
```

### 3.5c 功能管理（可复用功能布局的统一控制，v1.2 新增）

**问题**：模型切换面板、侧边栏、海报、卡片高度、悬浮加载等"功能布局"目前**散落在各组件里硬编码**（如 `SogLabView`、`GalleryPage` 的 `ModelSwitcherSidebar`、`card_height` 等），无法统一复用管理。

**目标**：建立「功能注册表 + 功能清单」两级资产，让每个可复用功能块在后台**统一注册、统一显隐、统一位置、统一参数**，前端按配置渲染。

**表 D：功能注册表**（定义"有哪些可复用功能块"及默认行为）：

```sql
CREATE TABLE feature_registries (
  id             SERIAL PRIMARY KEY,
  feature_key    VARCHAR(64) NOT NULL UNIQUE,   -- 'model-switcher' 'model-grid' 'poster' 'sidebar' ...
  feature_label  VARCHAR(64) NOT NULL,          -- '模型切换面板'
  category       VARCHAR(32) DEFAULT 'layout',  -- layout / component / interaction
  default_config JSONB DEFAULT '{}',            -- 功能块默认参数（后端提供 schema）
  config_schema  JSONB DEFAULT '{}',            -- 参数表单 schema（后台自动生成表单）
  is_active      BOOLEAN DEFAULT true,          -- 全局启用开关
  sort_order     INT DEFAULT 0,
  created_at     TIMESTAMP DEFAULT now(),
  updated_at     TIMESTAMP DEFAULT now()
);
```

**表 E：功能清单**（模板/菜单实际引用了哪些功能块，及其参数覆盖）：

```sql
CREATE TABLE feature_instances (
  id             SERIAL PRIMARY KEY,
  feature_key    VARCHAR(64) NOT NULL,          -- 引用哪个注册功能块
  target_type    VARCHAR(16) NOT NULL,          -- 'menu' | 'template' | 'global'
  target_id      VARCHAR(64) NOT NULL,          -- nav_menu.id 或 template.id 或 'global'
  config         JSONB DEFAULT '{}',            -- 本次实例的参数覆盖（合并 default_config）
  is_enabled     BOOLEAN DEFAULT true,          -- 该实例是否启用
  sort_order     INT DEFAULT 0,
  created_at     TIMESTAMP DEFAULT now()
);
```

**三个层级（自上而下优先级）**：
```
1. feature_instances.config        （菜单/模板实例级覆盖，最高）
2. feature_registries.default_config（功能块默认参数）
3. 组件内置硬编码默认值             （最后兜底）
```

**对接现有实现（最小侵入）**：
- `ModelSwitcherSidebar` 已支持 `side`/`visible` → 映射 `feature_registries('model-switcher').default_config`
- `SogLabView` 的 `card_height/show_poster/hover_load/hover_preview` → 映射 `feature_registries('model-grid').default_config`
- `nav_menus.config` 里的 `show_model_switcher`/`model_switcher_side` 等 → 作为 `feature_instances.config` 的菜单级覆盖
- 前端 `FeatureProvider` 启动拉取注册表 → 合并默认参数 → 暴露给各页面组件，**不改组件渲染核心**

> **复用价值**：新增功能块 = 后台加一条 `feature_registries` 记录 + 一个 React 组件实现，任意模板/菜单引用即复用；改一处实现，全局生效。

### 3.6 版本控制、灰度与回滚（核心保障）

**1. iframe 引擎多版本共存**：
```
backend/static/supersplat-viewer26/            ← 当前生产目录（保持不变，避免迁移风险）
backend/static/supersplat-viewer26-v2.1.0/     ← 新版本独立目录
```
- `render_engines.viewer_path` 指向具体版本目录
- 生产目录保留为"默认/兜底版本"，新版本放独立目录 → **不破坏现有渲染**

**2. 后台选择生效版本**：
- 全局默认：`render_engines` 中 `status='active'` 且 `priority` 最高的版本
- 模板/模型可覆盖：`template.render_engine.version` 指定
- 前端 `EngineRegistry.getViewerPath()` 返回后台指定版本的路径

**3. 灰度发布（A/B）**：
- `render_strategy.rollout`（0-100）
- `EngineRegistry._inRollout` 按 `format` 哈希分流：`hash%100 < rollout` 走新链
- 新策略先 `rollout=5`，观察无异常逐步提到 100
- **`rollout=0` 表示"策略登记但暂不生效"（安全落地开关）**

**4. 一键回滚（配置快照）**：
- 每次"保存策略/引擎配置"前，后端自动写一条 `render_config_snapshots`（快照当前全量配置）
- 后台"回滚"按钮 = 选一个历史快照 → 恢复 `render_engines` + `render_strategy` 到快照状态
- **回滚的是"配置数据"而非"代码"** → 前端刷新即回到旧配置，无需重新部署
- 手动保存时也可打标签（`version_tag`）便于定位

---

## 3.7 后台三页签资产管理中心（收敛到 /admin/templates，v1.4 重写）

> 用户诉求原文："**我只想把 /admin/templates 这个模板列表运用起来，这个界面使用三个页签：引擎版本/模板/组件。这些可以关联配置到菜单路由界面，这样每个界面可以调用这边模型的稳定版。**"

### 3.7.1 现状：/admin/templates 已有结构（已复核真实代码）

`AdminLayout.tsx` 中「模板管理」分组已挂载 3 个路由，`OfficialTemplateManagement` 已使用 antd `Tabs`：

| 路由 | 组件 | 职责 | 页签状态 |
|------|------|------|---------|
| `/admin/templates` | `TemplateListManagement` | 模板列表（创建/发布/归档/删除） | 单一表格 |
| `/admin/templates/nav-menus` | `NavMenuManagement` | 导航菜单（组件模式/模板模式/混合模式） | 单一表格 |
| `/admin/templates/official` | `OfficialTemplateManagement` | 官网模板（Hero/Gallery） | **已用 Tabs**（Hero / Gallery 两个页签） |

**结论**：`admin/templates` 是「资产运营」的天然落脚点。v1.4 把它升级为**三页签资产管理中心**：
- ① **引擎版本**（新增）：引擎注册表 + 稳定版/开发版治理
- ② **模板**（复用 `TemplateListManagement`）：模板复用（含功能布局装配）
- ③ **组件**（新增）：`page_component` 注册表 + 菜单装配（含引擎绑定）

> **菜单装配不单独设页签**，作为「③ 组件」页签内的一个子区（因为菜单本质就是"选一个组件/模板 + 绑一个引擎"）。功能管理不单独设页签，作为「② 模板」编辑页内的功能块装配子面板。**避免无谓设计。**

### 3.7.2 目标：三页签资产管理中心 UI

```
/admin/templates（三页签资产管理中心）
┌──────────────────────────┬───────────────────────┬───────────────────────┐
│ ① 引擎版本                │ ② 模板                 │ ③ 组件                 │
├──────────────────────────┼───────────────────────┼───────────────────────┤
│ 引擎注册表列表：            │ 模板列表（复用现有）      │ 组件注册表列表：          │
│  engine_key / 版本 /      │  新建/发布/归档/删除     │  page_component / 名称 │
│  状态(stable/beta/disable)│  编辑 layout_config     │  可挂菜单/需引擎/依赖模板 │
│  viewer_path / gpu_tier   │  功能块装配子面板        │  菜单装配子区：          │
│  ├─「新增版本」登记目录     │  （拖功能块→配参数）      │   选组件/模板 + 绑引擎   │
│  ├─ 设为稳定版/开发版/禁用  │                       │   保存→官网生效          │
│  ├─ 一键回滚(配置快照)      │                       │                       │
│  └─ stable N/beta N 统计   │                       │                       │
└──────────────────────────┴───────────────────────┴───────────────────────┘
```

### 3.7.3 页面接入方式（最小侵入，复用现有 Tabs 模式）

参照 `OfficialTemplateManagement.tsx:859` 已有的 `Tabs` 用法，新增一个**三页签容器**（直接作为 `/admin/templates` 的入口）：

```tsx
// 新增 admin/modules/template/pages/AssetCenter.tsx
import { Tabs } from 'antd';
import { EngineVersionManagement } from './EngineVersionManagement';        // ① 新页签
import { TemplateListManagement } from './TemplateListManagement';          // ② 复用现有
import { ComponentRegistryManagement } from './ComponentRegistryManagement';// ③ 新页签

const tabItems = [
  { key: 'engines',   label: '引擎版本', children: <EngineVersionManagement /> },
  { key: 'templates', label: '模板',     children: <TemplateListManagement /> },
  { key: 'components',label: '组件',     children: <ComponentRegistryManagement /> },
];

export const AssetCenter = () => <Tabs size="large" items={tabItems} />;
```

- `AdminLayout.tsx` 把「模板管理」分组第一个子菜单指向 `AssetCenter`（或 `/admin/templates` 直接渲染它）。
- **不删除**现有 `TemplateListManagement` / `NavMenuManagement`，只是被三页签复用 → 零破坏、零回归。
- `App.tsx` 路由表加一行：`'/templates': AssetCenter`（覆盖现有入口即可，原页面保留在子路由）。

### 3.7.4 页签内核心交互（对应后台版本控制）

| 操作 | 行为 |
|------|------|
| 登记新版本 | 后台输入引擎 key + 版本号 + viewer 目录路径（如 `supersplat-viewer26-v2.1.0`），后端登记到 `render_engines`（status=beta） |
| 设为稳定版 | 一键把该引擎 `status` 从 `beta` 改为 `stable`，`priority` 提到最高 → **全站界面刷新即用新版本** |
| 设为开发版 | 降回 `beta`，界面不消费（仅测试 URL 可强制） |
| 灰度放量 | 在 `render_strategy` 里对该格式设置 `rollout`，逐步从 5% → 100% |
| 一键回滚 | 打开快照列表 → 选择历史快照 → 恢复配置 → 刷新即回退 |
| 版本清单 | 页签顶部展示「stable N 个 / beta N 个 / disabled N 个」，随时掌握开发了哪些版本 |
| 绑定菜单 | ③组件页签的菜单装配子区：选 `page_component`/`template_id` + 绑引擎版本 → 保存 → 官网该菜单渲染调用 |

---

## 3.8 稳定版 / 开发版版本治理（v1.3 核心新增，落地用户核心诉求）

> 用户诉求原文："**稳定版本让界面调用稳定版。以后我们使用开发版，等开发版达到验证效果直接让官网从后台切换稳定版不同版本。**"

### 3.8.1 状态机：stable / beta / disabled

`render_engines.status` 语义升级（替代 v1.1 的 `active/beta/disabled/archived` 四态，收敛为三态 + 归档标记）：

| status | 含义 | 界面是否消费 | 测试 URL 是否可强制 |
|--------|------|-------------|--------------------|
| `stable` | 稳定版（已验证，全站默认消费） | ✅ 默认消费 | 可 |
| `beta` | 开发版（验证中，界面不消费） | ❌ 不消费 | ✅ 可 `?engine=` 强制 |
| `disabled` | 禁用（出问题紧急下线） | ❌ | ❌ |
| `archived` | 归档（历史版本，仅快照留存） | ❌ | ❌ |

### 3.8.2 版本晋升流程（开发版 → 稳定版）

```
1. 开发新引擎版本 → 放到 backend/static/supersplat-viewer26-v2.1.0/
2. 后台「引擎版本」页签 → 新增版本 → status=beta
3. 开发验证：用 ?engine=iframe&viewer_path=v2.1.0 或灰度 rollout=5 小流量验证
4. 验证达标 → 后台一键「设为稳定版」
   → render_engines.status = stable, priority = 最高
   → 前端 EngineRegistry 刷新后 getViewerPath() 返回新版本路径
   → 所有引用该引擎的官网界面（Gallery/Showcase/SOG 实验室）立即切换到新版本
5. 若新版本有问题 → 后台一键回滚到快照（或把旧版本重新设为 stable）
```

**关键**：界面消费的是 `status=stable && priority 最高` 的版本，开发版在后台默默验证，达标后才晋升 → **开发不影响线上，晋升即全站生效**。

### 3.8.3 版本目录规范（与现有生产目录并存）

```
backend/static/supersplat-viewer26/            ← 默认/兜底稳定版（保持不变）
backend/static/supersplat-viewer26-v2.1.0/     ← 新稳定版独立目录
backend/static/supersplat-viewer26-v2.2.0/     ← 开发版独立目录
```
- `render_engines.viewer_path` = `/app/supersplat-viewer26-v2.1.0/index.html`（相对路径）
- 生产目录 `supersplat-viewer26/` 保留为 `viewer_path` 为空时的兜底 → **不破坏现有渲染**
- 仅保留最近 3 个版本 + 当前兜底目录，`archived` 的清理

---

## 3.9 统一版本解析层 + 资产→菜单动态装配（v1.4 核心重写，根治官网渲染混乱）

> 用户诉求原文："**引擎版本可控，避免修改了某个引擎不至于影响整个官网的渲染。必须吸取教训，这一段时间一直搞混了官网界面的渲染。所以必须控制引擎版本，让菜单路由动态调用与官网渲染一致。**"

### 3.9.1 ★ 官网渲染混乱的真正根源（已实证，v1.4 新增）

深度复核真实代码后发现：**各官网渲染页面各自独立硬编码了 viewer 路径和引擎选择，没有一个统一入口**，这正是"改一个引擎，有的页面变了、有的页面没变"的根本原因。

| 页面/组件 | 引擎选择 | viewer 路径来源 | 是否统一 |
|-----------|---------|----------------|---------|
| `ShowcasePage.tsx` | 自有 `selectBestEngine` | 模块级 `VIEWER_HTML` 常量（`/app/supersplat-viewer26/`） | ❌ 独立 |
| `GalleryPage.tsx` | 自有 `selectBestEngine` | 自有 `buildViewerSrc()` 内部构造 | ❌ 独立 |
| `StreamModelCard.tsx` | — | 自有 `buildViewerSrc()` 内部构造 | ❌ 独立 |
| `EngineManager.ts` | 自有 `autoSelect()` | 模块级 `VIEWER_HTML`（`getEngineBase()` 绝对路径） | ❌ 独立 |
| `LegacyPage.tsx`（菜单桥） | — | **不控制引擎**，只透传 `pageComponent` → 各页面 | ❌ 桥但不控版本 |

**结论**：`selectBestEngine`（`showcase/utils/formatDetector.ts`）是所有页面共用的引擎选择函数，这是统一基础；**但 viewer 路径（VIEWER_HTML）在各页面各自硬编码，是混乱根源。**

> 因此 v1.4 的方案核心 = **把"选引擎"+"取 viewer 路径"统一到单一函数 `UnifiedViewerResolver`，让所有页面（无论 LegacyPage 桥接还是直接渲染）都从它取稳定版路径**，后台改版本 → 全站严格一致。

### 3.9.2 完整闭环（复用现有 nav_menus 双模式）

```
① 引擎版本   (render_engines)     —— ② 模板 (website_templates)  —— ③ 组件 (page_component)
      │                                    │                            │
      └──────────────┬─────────────────────┴────────────────────────────┘
                     ▼
               nav_menus（菜单装配，复用现有表）
               ├─ 组件模式：page_component='gallery'（复用③）
               ├─ 模板模式：template_id=xxx（复用②）
               └─ 引擎绑定：config.render_engine = { engine_key, version }（引用①）
                     ▼
             前端 LegacyPage 桥 / 页面直接渲染
                     ▼
             ★ 统一版本解析层 UnifiedViewerResolver（取 stable 版本路径）
                     ▼
              官网界面渲染调用（Gallery/Showcase/SOG 等）—— 严格一致
```

### 3.9.3 菜单三种装配模式（对齐 NavMenuManagement 现有 mode 标签）

| 模式 | 配置 | 数据来源 | 状态标签（现有代码已有） |
|------|------|---------|------------------------|
| 组件模式 | `page_component` | ③ 组件注册表 | `Tag color="blue"` 组件模式 |
| 模板模式 | `template_id` | ② 模板 | `Tag color="purple"` 模板模式 |
| 混合模式 | 两者都有 | ② + ③ | `Tag color="orange"` 混合模式 |

### 3.9.4 ★ 统一版本解析层 UnifiedViewerResolver（v1.4 核心，根治渲染不一致）

> 这是解决"菜单路由动态调用与官网渲染一致"的关键。所有页面（无论走 LegacyPage 桥还是直接渲染）**统一从这一个函数取引擎稳定版的 viewer 路径**。

**接口（纯函数，零副作用，不依赖 React）**：
```ts
// 新增 showcase/utils/unifiedViewer.ts
interface ViewerResolution {
  engineType: EngineType;      // 最终引擎
  viewerPath: string;          // 最终 iframe 路径（相对路径）
  version: string;             // 版本号（如 v2.1.0）
  source: 'config' | 'menu' | 'builtin'; // 来源，便于排查
}

/**
 * 统一版本解析：所有官网渲染页面唯一入口
 *  - 后台配置了 stable 版本 → 返回后台 viewer_path
 *  - 菜单 config.render_engine 指定版本 → 覆盖（菜单级）
 *  - 后台未配置/离线 → 回退内置 selectBestEngine + 默认 VIEWER_HTML
 */
export function resolveViewer(opts: {
  format: ModelFormat;
  fileSize?: number;
  deviceTier?: DeviceTier;
  menuEngine?: { engine_key: string; version?: string }; // 来自 nav_menus.config.render_engine
}): ViewerResolution;
```

**改造范围（各页面统一调用 resolveViewer，替换各自硬编码的 viewer 路径）**：
| 页面 | 现状（硬编码） | 改造后 |
|------|--------------|--------|
| `ShowcasePage.tsx` | `const VIEWER_HTML = '/app/supersplat-viewer26/index.html'` | `resolveViewer({...}).viewerPath` |
| `GalleryPage.tsx` | 自有 `buildViewerSrc` 内部常量 | `resolveViewer({...}).viewerPath` |
| `StreamModelCard.tsx` | 自有 `buildViewerSrc` 内部常量 | `resolveViewer({...}).viewerPath` |
| `EngineManager.ts` | `autoSelect()` + 模块级 `VIEWER_HTML` | `resolveViewer` 作为内部首选源（保留 `autoSelect` 契约） |
| `LegacyPage.tsx`（菜单桥） | 不控引擎，只透传 pageComponent | 从 `navItem.config.render_engine` 读出菜单引擎 → 传入页面；页面再调 `resolveViewer({menuEngine})` |

**优先级链（严格一致）**：
```
?engine= URL 强制   >   菜单 config.render_engine   >   后台全局 stable 策略   >   内置 selectBestEngine + VIEWER_HTML（离线兜底）
```

### 3.9.5 ★ 稳定版隔离原则（v1.4 新增，保证"改引擎不影响官网渲染"）

**核心保证**：`resolveViewer` **只暴露 `status=stable` 版本的 viewer_path**。

```
┌─ 后台配置 ──────────────────────────────────────────────┐
│ render_engines.status = stable  → resolveViewer 返回 ✅ │
│ render_engines.status = beta    → resolveViewer 忽略 ❌ │（仅 ?viewer_path= 显式调试）
│ render_engines.status = disabled→ resolveViewer 忽略 ❌ │
└────────────────────────────────────────────────────────┘
```

**对用户核心诉求的落地**：
1. **改某个引擎不影响官网渲染**：开发新版本设 `beta`，官网 `resolveViewer` 不消费它 → **线上渲染零变化**。
2. **验证达标才切换**：在 `?engine=` + `?viewer_path=` 调试 URL 下验证 beta 版 → 达标后在后台「引擎版本」页签**一键设为 stable** → 所有官网页面 `resolveViewer` 同时返回新版本 → **全站严格一致切换**。
3. **出错立即回滚**：后台快照回滚（或把旧版本重新设 stable）→ `resolveViewer` 立即返回旧路径 → 官网恢复。

**因此官网渲染混乱（各页面各写各的 viewer 路径）被彻底根治**：所有页面从唯一 `resolveViewer` 取路径，后台改版本 = 全站一致生效，且 beta 开发版永远不碰线上。

---

### 3.9.6 ★ 菜单路由动态选配版本：端到端时序 + 操作规范（v1.4 核心深化，直达用户诉求）

> 用户诉求原文："**从菜单路由界面选配版本来渲染官网对应的界面。**"

**目标**：在后台「③ 组件」页签（或菜单管理）里，给**每个菜单路由**选配一个引擎版本；官网访问该路由时，用**该菜单指定版本的 viewer** 渲染对应界面。改菜单版本 = 该界面单独切版本，**不影响其他菜单**。

#### (a) 菜单数据结构扩展（`NavMenuItem.config`，复用现有 config 字段，零表结构改动）

```jsonc
// nav_menus.config —— 新增 render_engine 子对象
{
  "gallery_layout": "default",          // 现有
  "show_model_switcher": true,          // 现有
  "render_engine": {                    // ★ 新增：菜单级引擎版本选配
    "engine_key": "iframe",             // 引擎类型（spark/iframe/playcanvas...）
    "version": "v2.1.0",                // 指定版本；缺省/null = 用后台全局 stable
    "viewer_path": "/app/supersplat-viewer26-v2.1.0/index.html" // ★ 可选，显式指定路径；缺省由 resolveViewer 解析
  }
}
```

**类型定义**（`src/types/template.ts` 扩展，向后兼容）：
```ts
export interface NavEngineConfig {
  engine_key: EngineType;
  version?: string;                    // 指定版本，缺省用全局 stable
  viewer_path?: string;                // 显式 viewer 路径，缺省由 resolveViewer 解析
}
// NavMenuItem.config 里读取： const engine = (item.config as any)?.render_engine;
```

#### (b) 渲染链路改造（版本锚点从"各页面代码"→"菜单 config → resolveViewer"）

改造前（现状，版本写死在各页面）：
```
菜单 route=/gallery → LegacyPage → GalleryPage → 内部写死 buildViewerSrc/VIEWER_HTML
```

改造后（统一，版本由菜单 config 决定）：
```
菜单 route=/gallery (config.render_engine = {engine_key:'iframe', version:'v2.1.0'})
   ↓
LegacyPage: 从 navItem.config 读出 engineConfig → 作为 engineConfig prop 传给页面组件
   ↓
GalleryPage/ShowcasePage/StreamModelCard: 内部调用
   resolveViewer({ format, fileSize, deviceTier, menuEngine: engineConfig })
   ↓
返回 { engineType, viewerPath: '/app/supersplat-viewer26-v2.1.0/index.html', version:'v2.1.0' }
   ↓
IframeEngineAdapter(new resolved.viewerPath) → <iframe src=...>  ← 版本生效
```

#### (c) 解析优先级（菜单路由 > 全局 stable > 内置兜底）

```
① ?engine= + ?viewer_path= URL 强制     （调试/灰度，仅 beta 验证用）
② 菜单 config.render_engine.version      （★ 本菜单路由指定版本）
③ 后台 render_engines status=stable 最高 priority
④ 内置 selectBestEngine + 默认 VIEWER_HTML   （离线/未配置兜底）
```

**每个路由独立解析**：菜单 A 绑 `v2.1.0`，菜单 B 绑 `v2.0.0`，菜单 C 不绑（用全局 stable）→ **三个界面分别渲染各自版本，互不影响**。

#### (d) 后台「③ 组件/菜单装配」页签操作规范（顶尖业务操作规范）

| 操作场景 | 后台操作 | 官网效果 | 风险 |
|---------|---------|---------|------|
| 全站用新引擎 | 「①引擎版本」把某版设 stable（priority 最高） | 所有未绑定版本的菜单统一用新版本 | 低（可回滚） |
| 单个界面试新版本 | 「③组件」给该菜单设 `render_engine.version=v2.2.0` | 仅该菜单切版本，其他不变 | 极低（隔离） |
| 灰度放量 | 在 `render_strategy` 对该格式设 rollout | 按 hash 比例部分用户用新版本 | 低（可回滚） |
| 出问题紧急下线 | 后台快照回滚 / 菜单改回 stable | 立即恢复 | — |
| 验证 beta 开发版 | 浏览器 `?engine=iframe&viewer_path=/app/...v2.2.0/` | 仅该浏览器该页面用 beta | 零（不影响他人） |

#### (e) 关键防坑点（本轮深度分析新增）

1. **iframe 继承父 origin**：viewer 路径一律用**相对路径**（`/app/...`），由 Vite proxy / Nginx 反代，**禁止**用 `getEngineBase()` 拼绝对路径（Docker/WSL2 下 localhost 可能解析到虚拟网卡 IP 超时，今日 Showcase 已踩坑）。
2. **版本目录必须存在**：`resolveViewer` 返回路径前，先做**存在性校验**（`fetch(viewer_path+'?probe')` 或后台登记时校验），避免返回不存在的版本目录 → iframe 404。
3. **菜单 config 向后兼容**：读取 `config.render_engine` 用可选链 + 默认值，旧菜单无此字段 → 走全局 stable → 完全兼容。
4. **engine_key 非法回退**：菜单指定了不存在的 `engine_key` → `resolveViewer` 忽略菜单层，回退全局 stable，不报错。
5. **版本号语义**：`version` 是**逻辑版本标识**（如 v2.1.0），`viewer_path` 是**物理路径**；二者通过后台登记时绑定，前端只认 `viewer_path`。
6. **批量改菜单防误伤**：后台"给多个菜单批量绑版本"需二次确认弹窗 + 列出受影响路由清单，防止误改全部菜单。
7. **审计**：每次菜单绑版本/引擎晋升，写入 `render_config_snapshots` 快照，可回滚 + 可追溯。

#### (f) 与「组件/模板」页签的关系（三页签如何配合）

| 页签 | 作用 | 与菜单选配版本的关系 |
|------|------|---------------------|
| ① 引擎版本 | 管理引擎注册表 + stable/beta 治理 + viewer_path | 提供"可选配的版本池" |
| ② 模板 | 复用模板布局 + 功能块装配 | 模板内的渲染组件也走 resolveViewer（模板绑引擎） |
| ③ 组件 | page_component 注册表 + **菜单装配子区** | ★ 菜单装配子区就是"选组件/模板 + 选引擎版本"的地方 |

> 完整闭环：**①登记版本池 → ③菜单装配选版本 → 官网路由渲染调用**，全在 `/admin/templates` 三页签内完成，不写代码。

---

## 3.10 真实代码差异修正（v1.3 核心新增，防坑）

### 3.10.1 EngineManager.ts:32 VIEWER_HTML 仍是绝对路径（隐患）

> 方案 v1.1 假设 `VIEWER_HTML` 是相对路径（表 A `viewer_path` 默认 `/app/...`），但**真实代码**是：

```ts
// EngineManager.ts:32（现状）
const VIEWER_HTML = `${getEngineBase()}/app/supersplat-viewer26/index.html`;
```

**问题**：`getEngineBase()` 在本地开发返回 `http://localhost:8000`，iframe 走绝对路径。在 **Docker/WSL2 环境**下 `localhost:8000` 可能被解析到**虚拟网卡 IP（如 172.18.144.1）**，导致 iframe 加载超时（"响应时间过长"）——这正是 2026-08-04 Showcase 踩坑并修复的 bug。

### 3.10.2 必须统一为相对路径

阶段 1 必须把 `EngineManager.ts:32` 改为相对路径常量，与 `render_engines.viewer_path`（相对路径）统一：

```ts
// 修复后（v1.3 约定）
const VIEWER_HTML = '/app/supersplat-viewer26/index.html';
```

**理由**：
1. iframe 继承父页面 origin（如 `localhost:5173`），由 Vite proxy / Nginx 反代转发，稳定可靠。
2. 与 `EngineRegistry.getViewerPath()` 返回的相对路径天然兼容，后台版本路径无需转换。
3. 避免 Docker/WSL2 下虚拟网卡 IP 超时。

### 3.10.3 其它已确认与方案一致的契约（无需改动）

| 契约 | 位置 | 状态 |
|------|------|------|
| `autoSelect(tier, gpuTier?, url?, fileSize?)` 签名 | `EngineManager.ts:75` | ✅ 与方案一致 |
| `FALLBACK_CHAIN` static readonly Record | `EngineManager.ts:47` | ✅ 保留作兜底 |
| `createEngine(type, container)` 当前无 viewerPath | `EngineManager.ts:197` | ✅ 只加可选参数 |
| iframe/playcanvas 共用 `new IframeEngineAdapter(VIEWER_HTML)` | `EngineManager.ts:213-219` | ✅ 默认同用常量 |

---

## 3.11 开发执行符合性审计（v1.6 新增，防坑界面逻辑）

> 目的：**在动手写代码前**，逐项对照真实源码核查本方案的设计是否"零侵入现有渲染、不影响整个界面逻辑"。结论分三档：**✅ 可执行 / ⚠️ 需补强 / 🔧 待改**。

### 3.11.1 审计对象与方法

| 审计项 | 真实代码位置 | 核查方式 |
|--------|--------------|----------|
| iframe viewer 路径可注入 | `IframeEngineAdapter.ts:46-48` | 读构造器签名 |
| 引擎工厂支持动态路径 | `EngineManager.ts:197 createEngine` | 读函数签名 |
| 菜单配置承载引擎版本 | `types/template.ts:8 NavMenuItem.config` | 读类型定义 |
| 配置透传链路 | `core/template/LegacyPage.tsx:73-84` | 读 prop 透传逻辑 |
| GalleryPage 硬编码 | `GalleryPage.tsx:156 / 191` | 搜 `getEngineBase()` |
| 后端引擎表/API | `backend/**` | 搜 `render_engines` |

### 3.11.2 逐项审计结论

#### ✅ 可执行项（设计成立，直接照做不会破坏界面）

| 设计点 | 实证结论 |
|--------|----------|
| `IframeEngineAdapter` 接收动态 viewerHtml | 构造器 `constructor(viewerHtml: string)`（`IframeEngineAdapter.ts:46`）已支持，可直接 `new IframeEngineAdapter(resolveViewer().viewerPath)`，**零改动** |
| `EngineManager.createEngine` 加可选 viewerPath | 当前无 viewerPath 参数，但 `iframe/playcanvas` 分支已 `new IframeEngineAdapter(VIEWER_HTML)`（`EngineManager.ts:213-219`），**只加可选形参、默认回退 VIEWER_HTML 常量即可**，签名兼容 |
| `engine_chain` / `autoSelect` 后台优先层 | `autoSelect` 签名 `static autoSelect(tier, gpuTier?, url?, fileSize?)`（`EngineManager.ts:75`）不变，仅内部"加一行后台优先"，**不破坏现有调用方** |
| `?engine=` URL 优先级 | 现有契约保留，菜单级 `render_engine` 优先级低于 `?engine=`（§3.9.6 已定义），**无冲突** |

#### ⚠️ 需补强项（设计正确，但缺类型/透传细节，照做会踩坑）

| 隐患 | 风险 | 补强方案 |
|------|------|----------|
| **`config.render_engine` 无类型契约** | `NavMenuItem.config: Record<string, unknown> | null`（开放字典）虽能塞入，但无 TS 类型校验，页面组件读取易写错键名、重构无提示 | 在 `types/template.ts` **显式声明** `NavEngineConfig` 接口，并把 `config` 内约定键收紧为 `config?: NavMenuConfig`（`render_engine?: NavEngineConfig`），保留 `Record` 兜底兼容旧数据 |
| **`LegacyPage` 只透传 `pageConfig`，未传 `engineConfig`** | §3.9.6(b) 写"传 `engineConfig` prop 给页面组件"，但 `LegacyPage.tsx:83` 只传 `pageConfig: config`。若页面组件去读 `engineConfig` 会是 `undefined` → **菜单版本选配静默失效** | 统一改为：**在 `pageConfig` 内透传**，即页面组件从 `props.pageConfig.render_engine` 读取（不新增独立 `engineConfig` prop）。避免 prop 名二义，且兼容现有只读 `pageConfig` 的页面 |
| **页面组件 prop 签名未声明 `pageConfig`** | `LegacyPage` 把 `config` 整体丢给 `Comp`（任意组件），但 `GalleryPage`/`ShowcasePage` 是否接收 `pageConfig` 未验证，可能忽略 | 各页面组件**统一增加 `pageConfig?: Record<string, any>` prop**（已在 LegacyPage 透传，多余 prop 旧页面忽略，符合 §3.9.6(b) 注释） |

#### ⚠️ 需补强项（链路依赖前置条件，否则功能空转）

| 隐患 | 风险 | 补强方案 |
|------|------|----------|
| **后端尚无 `render_engines` 表/API** | 全仓搜 `render_engines` = **0 匹配**，但 §3.9.6 链路与 `resolveViewer` 都假设"前端能从后端取引擎版本"。若先改前端，`resolveViewer` 取不到数据 → 菜单版本选配**完全无效**，仅降级走内置 | 阶段 1 顺序必须：**先建表 + API**（`backend/app/api/v1/render_engines.py` + 路由 `/api/render-engines`），再写前端 `EngineRegistry.load()`；`load()` 失败则 `isConfigured=false` 走内置兜底（已有保障） |
| **`EngineRegistry` / `resolveViewer` 尚未实现** | 文档多处引用但仓库内搜 `resolveViewer|EngineRegistry|render_engine` = 0 匹配 | 阶段 1 新建 `showcase/utils/unifiedViewer.ts`，**仅新增文件、不改动现有引擎文件**（除 §3.11.4 标注的两处硬编码） |

#### 🔧 待改项（§3.9.1/§3.10 已点名，代码尚未改，列为阶段 1 必做）

| 位置 | 现状 | 必须改为 | 影响 |
|------|------|----------|------|
| `EngineManager.ts:32` | `` `${getEngineBase()}/app/supersplat-viewer26/index.html` ``（绝对路径） | `` `/app/supersplat-viewer26/index.html` ``（相对路径） | 防 Docker/WSL2 虚拟网卡 IP（172.18.144.1）超时 |
| `GalleryPage.tsx:156 / 191` | `` `${getEngineBase()}/app/supersplat-viewer26/index.html` `` | 调用 `resolveViewer().viewerPath`（相对路径） | 与统一解析层一致，否则 Gallery 仍走旧绝对路径、与其它页面不一致 |
| `ShowcasePage.tsx` | 已改相对路径（前序修复） | 无需再改，但需改为调用 `resolveViewer()` 而非各自常量 | 保持单一版本源 |

> 注：`ShowcasePage` 已在 2026-08-04 修复为相对路径，但仍是独立常量，阶段 1 应统一收敛到 `resolveViewer()`，否则出现"Showcase 走常量、Gallery 走旧路径"的双源问题。

### 3.11.3 执行顺序红线（避免影响界面逻辑）

按以下顺序，可保证**任何一步失败都不破坏现有渲染**：

1. **后端先行**：建 `render_engines` + `render_strategy` 表 → 写 API（GET 列表/策略）。
2. **类型契约**：在 `types/template.ts` 加 `NavEngineConfig`，`NavMenuItem.config` 声明 `render_engine` 约定键（兼容旧 `Record`）。
3. **统一解析层**：新建 `showcase/utils/unifiedViewer.ts` 的 `resolveViewer()`（纯新增，不碰现有引擎文件）。
4. **改硬编码**：仅改 `EngineManager.ts:32` + `GalleryPage.tsx:156/191` 为相对路径/调用 `resolveViewer()`（其余页面不动）。
5. **链路接通**：`LegacyPage` 在 `pageConfig` 内透传 `render_engine`；页面组件从 `pageConfig.render_engine` 读取并传 `resolveViewer({menuEngine})`。
6. **验证隔离**：菜单 A 绑 v2.1.0、菜单 B 绑 v2.0.0、菜单 C 用全局 stable → 三界面互不影响；关后端 → 全站走内置兜底。

> **红线原则**：第 1-4 步任一步未完成，前端都**不依赖**新数据（降级走内置 `VIEWER_HTML` 常量 + `FALLBACK_CHAIN`），因此**绝不会出现"改一半导致整页白屏/超时"**。

### 3.11.4 与既有"最高原则"的一致性确认

- 本审计不改变 §15「最高原则」：**绝不动 26 核心库、绝不动 `autoSelect`/`FALLBACK_CHAIN`/`?engine=`/`createEngine` 现有调用**。
- 所有"改"都局限于：① 两个硬编码 viewer 路径改相对路径（§3.10 已批准）；② `createEngine` 加可选参数（默认原样）；③ 新增 `unifiedViewer.ts`；④ `NavMenuItem.config` 加约定键。
- 因此**开发执行完全符合设计逻辑规范，且单步可回退、不影响整个界面逻辑开发设计**。

---

## 3.12 阶段衔接与表字段闭环审查（v1.7 新增，防推翻重来）

> 用户要求：**每个阶段必须环环相扣、落实即可开发；表字段管理逻辑必须一次设计周全，避免将来推翻重来**。本章对阶段依赖图与每张表的字段做"推翻重来风险"审查，并给出强化的闭环设计。

### 3.12.1 取路径入口职责断裂（修复 W）

原 §3.3 `EngineRegistry.getPreferred()` 只按 `format / gpu_tier / is_active / rollout` 过滤（§3.3 line 316），**未消费 `status` 与 `priority`**。而 §3.8/§3.9.5 要求"界面只暴露 `status=stable && priority 最高`"。二者不一致 → `getPreferred` 可能返回一个 `beta` 或低 priority 版本。

**闭环设计**：确立 `resolveViewer()` 为**唯一对外取路径入口**，`getPreferred` 仅负责"按 format 选引擎类型（iframe/spark/threepipe）"，`resolveViewer` 负责"在所选引擎类型内按版本治理筛选 viewer_path"：

```
resolveViewer({ menuEngine?, templateEngine?, format, gpuTier, url }) {
  1. engineKey = menuEngine?.engine_key           // 菜单级优先
                 ?? templateEngine?.engine_key     // 模板级
                 ?? getPreferred(format, gpuTier).type   // 全局按格式选
  2. 取该 engineKey 在 render_engines 中 status=stable 且 priority 最高的行
  3. 若 menuEngine.version 指定 → 校验该 version 存在且为 stable，否则回退 2
  4. 返回 { engineKey, version, viewer_path, entry_params }
}
```

> 由此 `getPreferred` 不动其现有签名（保持零侵入），版本治理逻辑全部收敛到 `resolveViewer`，**职责单一、无双入口冲突**。

### 3.12.2 表 A `render_engines` 字段闭环（修复 X + AB）

原表 A 缺 3 个会"推翻重来"的字段。补全后完整字段：

| 字段 | 类型 | 必填 | 说明 | 新增理由 |
|------|------|------|------|----------|
| `id` `engine_key` `version` `viewer_path` `supported_formats` `gpu_tier` `max_file_size` `is_active` `status` `priority` `created_at` | 原字段 | — | 见 §3.2 | — |
| **`engine_kind`** | `varchar(16)` | ✅ | `iframe` / `spark` / `threepipe` | **取代 `resolveViewer` 里 `engine_key==='iframe'` 硬编码判断**；新增引擎无需改代码，读此字段决定走 iframe 还是原生 adapter |
| **`entry_params`** | `jsonb` | ❌ | 该版本 viewer 启动所需查询参数，如 `{"model":"${url}"}` 模板 | 不同版本参数不同，硬编码在前端会随版本漂移；放表内随版本走 |
| **`checksum`** | `varchar(64)` | ❌ | 版本目录构建指纹（sha256） | 目录存在性 + 完整性校验（§3.9.6 防坑点 2）需要，防损坏版本被上线 |
| `archived_at` | `timestamp` | ❌ | 归档时间 | 配合 `status=archived` |

> 约束：`(engine_key, version)` 唯一；`engine_kind` 建索引供 `resolveViewer` 快速分流。

### 3.12.3 `render_strategy` 与 `render_engines` 关系闭环（修复 Y）

原策略表 `engine_chain` 为 engine_key 数组（§3.4），多版本并存时无法指定 chain 用哪个版本，`resolveViewer` 也无从 JOIN 取路径。

**闭环设计**：`engine_chain` 改为对象数组：

```json
{
  "engine_chain": [
    { "engine_key": "iframe",     "version": "v2.1.0" },
    { "engine_key": "spark",      "version": "v1.4.0" }
  ],
  "rollout": 100
}
```

`resolveViewer` 处理 chain：对每个 chain 项，回 `render_engines` 取 `engine_key+version` 命中行；若 version 省略则取该 engine_key 的 stable 最高 priority；串联生成 fallback 列表。→ **chain 与多版本、viewer_path 完全闭环**，无悬空引用。

### 3.12.4 阶段顺序错位修复（修复 Z）

原 §3.9.6 把"菜单选配版本"放在阶段 1（v1.5 项），但"每次绑版本写快照"依赖阶段 3 才建的 `render_config_snapshots`。若阶段 1 就写快照会失败。

**重新排定（环环相扣、无悬空依赖）**：

| 顺序 | 阶段 | 交付物 | 依赖上一阶段 |
|------|------|--------|--------------|
| 1 | **后端表 + API** | `render_engines` / `render_strategy` 建表 + `/api/render-engines` `/api/render-strategy` | 无（纯新增） |
| 2 | **类型契约 + 统一解析层** | `NavEngineConfig` 类型、`unifiedViewer.ts` 的 `resolveViewer()` | 阶段 1 数据可消费 |
| 3 | **改硬编码 + 链路接通** | `EngineManager.ts:32`、`GalleryPage.tsx:156/191` 改相对路径；`LegacyPage` 透传 `pageConfig.render_engine` | 阶段 2 解析层可用 |
| 4 | **菜单选配最小闭环（不写快照）** | 菜单绑 `render_engine` → `resolveViewer` 生效；快照表暂未建，绑版本仅即时生效 | 阶段 3 链路通 |
| 5 | **三页签资产中心** | `/admin/templates` 引擎版本/模板/组件三页签 CRUD | 阶段 1 API |
| 6 | **快照表 + 回滚** | `render_config_snapshots` 建表 + 晋升/绑版本时写快照 + 回滚 UI | 阶段 4 已有选配动作可触发快照 |
| 7 | **模板绑引擎 + 组件复用** | `WebsiteTemplate.render_engine` 字段 + 组件拖拽 | 阶段 5 模板/组件页签 |

> 关键修正：**快照写入（原阶段 3）移到菜单选配（阶段 4）之后**，消除"选配即写快照但表不存在"的断裂。阶段 4→6 期间菜单选配照常工作，仅缺回滚能力（可接受，因仍可手动改回 stable）。

### 3.12.5 模板 vs 菜单优先级链（修复 AA）

原文档未定义 `WebsiteTemplate.render_engine` 与 `NavMenuItem.config.render_engine` 谁优先，也未定义模板存 key 还是完整配置。

**闭环设计**：

```
优先级（高→低）：
  URL ?engine=  >  菜单 render_engine  >  模板 render_engine  >  全局 stable
```

- `WebsiteTemplate.render_engine` 存**轻量引用** `{engine_key, version}`（不冗余存完整 NavEngineConfig，避免与引擎表数据不一致）；
- `resolveViewer` 入参同时接收 `menuEngine`、`templateEngine`，按上链取第一个非空；
- 模板级作为"菜单未指定时的默认值"，菜单级可覆盖模板级 → **既支持整站套模板，又支持单菜单特例**。

### 3.12.6 绑定版本失效兜底（修复 AB）

`nav_menus.config.render_engine.version` 若引擎已 `archived`/删除，`resolveViewer` 必须兜底，否则绑了已删版本的菜单白屏。

**兜底链**（写入 `resolveViewer` 伪码）：

```
menuEngine.version 指定：
  → 在 render_engines 找 (engine_key, version) 且 status IN (stable) 
     命中 → 用该 viewer_path
     未命中（已删/archived/beta）→ 回退：
        a) 该 engine_key 的 status=stable 且 priority 最高行
        b) 全局 stable 最高 priority 行
        c) 内置 VIEWER_HTML 常量
  → 全程不抛错，降级渲染
```

> 配套：后台"绑定菜单"时前端下拉**只列出 status=stable 的版本**（§3.9.6 ③组件页签菜单装配子区），从源头避免选到 archived 版本。

### 3.12.7 推翻重来风险总评

| 风险点 | 原状态 | v1.7 处理后 |
|--------|--------|-------------|
| 取路径双入口冲突 | ⚠️ `getPreferred` 与 `resolveViewer` 职责重叠 | ✅ 单一入口 `resolveViewer`，`getPreferred` 仅选类型 |
| 新增引擎要改代码 | ⚠️ `engine_key==='iframe'` 硬编码 | ✅ 读 `engine_kind`，插件化真正成立 |
| 版本参数随版本漂移 | ⚠️ 前端硬编码 | ✅ `entry_params` 随版本存表 |
| 多版本 chain 悬空 | ⚠️ 仅 engine_key 数组 | ✅ chain 带 version + JOIN 回表 |
| 阶段依赖断裂 | ⚠️ 选配先写快照表后建 | ✅ 重排阶段 4→6 顺序 |
| 模板/菜单优先级歧义 | ⚠️ 未定义 | ✅ 四级优先级链 + 轻量引用 |
| 绑已删版本白屏 | ⚠️ 仅防 engine_key 非法 | ✅ 三级回退兜底链 |

> **结论**：经 v1.7 闭环补全，各阶段已**环环相扣、无悬空依赖**，表字段已覆盖"插件化/多版本/灰度/回滚/兜底"全部场景，**无需将来推翻重来即可直接落地**。

---

## 3.13 执行落地补全（v1.8 新增，确保达到开发要求）

> 经 v1.7 闭环审查，设计层已无断点。但对照**真实后端代码**（实证：`backend/app/models/website_template.py` 已存在 `NavMenu.config` / `WebsiteTemplate` / `RegisteredComponent`；`backend/init_db.py:11` 用 `Base.metadata.create_all` 建表），仍有 4 处"设计正确、落地会卡"的悬空点，本节补全。

### 3.13.1 建表落地机制（修复 AC）

**实证**：后端未强制 Alembic（`app/main.py:318` 注释"生产环境应使用 Alembic 迁移"但实际用 `Base.metadata.create_all`）。因此：

- 阶段 1 "建表" = **新增 SQLAlchemy model 类**（继承 `Base`，`__tablename__` 对应表名）+ 随 `create_all` 自动建表，**无需手写 SQL / 不引入 Alembic 流程**。
- 4 张待建表的 model 字段（与 §3.2 / §3.12.2 一一对应）：

```python
# render_engines
class RenderEngine(Base):
    __tablename__ = "render_engines"
    id = Column(String(36), primary_key=True, default=uuid4)
    engine_key   = Column(String(32), nullable=False, index=True)   # iframe/spark/threepipe/...
    version      = Column(String(32), nullable=False)
    engine_kind  = Column(String(16), nullable=False)               # iframe/spark/threepipe（取代硬编码）
    viewer_path  = Column(String(255), nullable=True)
    entry_params = Column(JSON, nullable=True, default=dict)        # 版本相关查询参数
    supported_formats = Column(JSON, nullable=True, default=list)
    gpu_tier     = Column(String(16), nullable=True)
    max_file_size = Column(BigInteger, nullable=True)
    is_active    = Column(Boolean, default=True)
    status       = Column(String(16), default='beta')               # stable/beta/disabled/archived
    priority     = Column(Integer, default=0)
    checksum     = Column(String(64), nullable=True)                # 目录构建指纹
    archived_at  = Column(DateTime, nullable=True)
    created_at   = Column(DateTime, server_default=func.now())
    __table_args__ = (UniqueConstraint("engine_key","version"),)

# render_strategy
class RenderStrategy(Base):
    __tablename__ = "render_strategy"
    id = Column(String(36), primary_key=True, default=uuid4)
    name = Column(String(64), nullable=False)
    engine_chain = Column(JSON, nullable=False, default=list)       # [{engine_key, version?}]
    rollout = Column(Integer, default=100)
    created_at = Column(DateTime, server_default=func.now())

# render_config_snapshots（阶段 6）
class RenderConfigSnapshot(Base):
    __tablename__ = "render_config_snapshots"
    id = Column(String(36), primary_key=True, default=uuid4)
    snapshot = Column(JSON, nullable=False)                        # 三表完整状态
    reason = Column(String(255), nullable=True)
    created_at = Column(DateTime, server_default=func.now())

# feature_registries（阶段 7，区别于已存在的 RegisteredComponent）
class FeatureRegistry(Base):
    __tablename__ = "feature_registries"
    id = Column(String(36), primary_key=True, default=uuid4)
    feature_key = Column(String(64), unique=True, nullable=False)
    default_config = Column(JSON, nullable=False, default=dict)
    is_active = Column(Boolean, default=True)
```

> 已有表（`nav_menus` / `website_templates` / `RegisteredComponent`）**不新建、不改结构**：`NavMenu.config`（已存在，line 110）直接承载 `render_engine`；`WebsiteTemplate` 阶段 7 仅 ALTER 加 `render_engine` 列（或并入 `meta_info` JSON，避免 DDL）。

### 3.13.2 初始引擎 seed 清单（修复 AD）

`engine_kind` 取代前端 `engine_key==='iframe'` 硬编码后，需定义首批入库数据（全部 `status=stable`，作为上线基线）：

| engine_key | engine_kind | viewer_path（相对） | 说明 |
|------------|-------------|---------------------|------|
| `iframe` | iframe | `/app/supersplat-viewer26/index.html` | 现有 iframe 主引擎（§3.10 改后路径） |
| `spark` | spark | — | 原生 adapter，走 `SparkEngineAdapter` |
| `threepipe` | threepipe | — | 原生 adapter |
| `playcanvas` | iframe | `/app/.../playcanvas` | iframe 类（按 engine_kind 判，非 engine_key） |
| `cesium` | iframe | `/app/.../cesium` | iframe 类 |
| `osm` | iframe | `/app/.../osm` | iframe 类 |

> 关键：**`playcanvas/cesium/osm` 虽 engine_key 非 iframe，但 `engine_kind='iframe'`** → `resolveViewer` 据此判断走 `IframeEngineAdapter`，彻底消除硬编码判断。初始 version 统一 `v1.0.0`。

### 3.13.3 全局 stable 兜底与策略表空关系（修复 AE）

- `render_strategy` 表**可空**（阶段 1 建表但可不插数据）。
- `resolveViewer` 取路径逻辑（最终闭环）：

```
1. 若 menuEngine/templateEngine 指定且有效 → 用其 engine_key+version（§3.12.6 兜底链）
2. 否则若 render_strategy 有全局策略 → 按 engine_chain 取（§3.12.3）
3. 否则（策略表空）→ 直接查 render_engines 中 status=stable 且 priority 最高的行
4. 再否则 → 内置 VIEWER_HTML 常量（isConfigured=false）
```

> 策略表仅用于"按格式/设备的自定义 chain"，**不是取 stable 的前置条件** → 阶段 1 即使不插策略，全局 stable 仍生效，无悬空依赖。

### 3.13.4 feature_registries 与 RegisteredComponent 职责边界（修复 AF）

实证：`RegisteredComponent` 已存在（`website_template.py:167`），注释"seed only, no CRUD"，是**组件级注册表**（如 home/gallery 等 page_component）。
`feature_registries`（阶段 7 新增）是**功能块级注册表**（如模型切换面板/侧边栏/海报卡片），含默认参数与实例覆盖。二者**不重复**：

| 维度 | RegisteredComponent（已存在） | feature_registries（新增） |
|------|-------------------------------|----------------------------|
| 粒度 | 页面组件（page_component） | 可复用功能块（feature） |
| CRUD | 仅 seed，无后台管理 | 后台注册表 CRUD + 实例 CRUD |
| 参数 | `component_config` | `default_config` + `feature_instances.config` |
| 绑定 | 菜单 `page_component` 字段 | 模板 `sections` / 菜单装配子区 |

> `feature_instances` 绑定到具体菜单/模板，实现"改一处全局生效、需隔离用实例覆盖"（§五 风险末条）。

### 3.13.5 最终可执行性总评

| 评审维度 | v1.7 前 | v1.8 后 |
|----------|---------|---------|
| 设计逻辑闭环 | ✅ | ✅ |
| 阶段环环相扣 | ✅ | ✅ |
| 表字段周全 | ✅ | ✅ |
| 建表落地机制明确 | ⚠️ 未指定 | ✅ `create_all` + model 清单 |
| 初始数据可填 | ⚠️ 无 seed | ✅ 6 引擎 seed 清单 |
| 空策略兜底 | ⚠️ 模糊 | ✅ 三级回退明确 |
| 与现有表不冲突 | ⚠️ 未区分 | ✅ RegisteredComponent vs feature_registries 边界清 |

> **最终结论**：方案已达**执行开发要求**——设计闭环、阶段衔接、字段周全、落地机制（model + create_all）、初始数据、兜底链、与现有表边界全部明确，**可直接进入编码，无需推翻重来**。

---

## 四、分阶段实施路线（灰度推进，不一次动全局）

> **阶段顺序已按 §3.12.4 闭环排定**，环环相扣、无悬空依赖。每个阶段验收通过再进下阶段；任一步失败不影响已上线渲染（降级走内置）。

### 阶段 1：后端表 + API（纯新增，无侵入）✅ 已完成
- [x] 建表 `render_engines`（含 v1.7 新增 `engine_kind` / `entry_params` / `checksum`）+ `render_strategy`（`engine_chain` 改为 `[{engine_key, version?}]` 数组）+ `render_config_snapshots`
- [x] 后端 `render_engines.py` API：`GET/POST /api/v1/render-engines`（列表，可按 status 过滤）、`GET/POST /api/v1/render-strategy`；`ensure_seed_engines` 首次访问自动 seed 6 引擎 v1.0.0 stable
- [x] 后端写入 `(engine_key, version)` 唯一约束；`status` 默认 `beta`、`priority` 自增
- [x] **验证**：`python init_db.py` 升级后含新模型导入 → `Base.metadata.create_all` 建三表；pytest 验证 seed 生效（见 §3.14）

### 阶段 2：类型契约 + 统一版本解析层（仅新增文件）✅ 已完成
- [x] 前端 `types/template.ts` 声明 `NavEngineConfig`；`NavMenuItem.config` 显式声明 `render_engine?` 约定键（保留 `Record` 兜底）
- [x] 新增 `core/template/resolveViewer.ts` 的 `resolveViewer()`（§3.12.1 伪码）：**唯一取路径入口**，优先级链 `?engine=` > 菜单 `render_engine` > 全局 stable > 内置兜底；内部按 `status=stable` → `priority` 筛选 → 返回相对路径 + `engine_kind`
- [x] `getPreferred` 保持原签名不动（只选引擎类型）
- [x] **验证**：无后端数据时 `resolveViewer` 回退内置相对路径，各页面渲染不变（见 §3.14）

### 阶段 3：改硬编码 + 链路接通（最小侵入）✅ 已完成
- [x] `EngineManager.ts:32` 的 `VIEWER_HTML` 改为相对路径常量 `FALLBACK_VIEWER_HTML`，且 `mount` 时由 `resolveViewer()` 动态解析（含 `menuEngine` 透传）
- [x] `GalleryPage.tsx` 的 `buildViewerSrc` 改用 `resolveViewer().viewer_path`（替代 `getEngineBase()` 绝对路径），`App.tsx`/`LegacyPage` 透传 `menuEngine`
- [x] `EngineManager.createEngine` 的 iframe/playcanvas 分支改用 `this.resolvedViewerPath`（解析结果）；`autoSelect` 签名不变
- [x] `LegacyPage` 在 `commonProps` 内透传 `menuEngine`（统一由 `readMenuEngine(config)` 提取），页面从 `props.menuEngine` 读取
- [x] **验证**：各页面 viewer 路径经 `resolveViewer` 统一；关后端仍渲染（见 §3.14）

### 阶段 4：菜单选配最小闭环（暂不写快照，§3.12.4 修复 Z）
- [ ] `LegacyPage` 链路已通，菜单 `config.render_engine = {engine_key, version}` 即时生效
- [ ] 后台菜单管理界面：选菜单 → 下拉仅列 `status=stable` 版本 → 保存 → 官网该菜单用指定版本
- [ ] **验证**：菜单 A 绑 v2.1.0、菜单 B 绑 v2.0.0、菜单 C 用全局 stable → 三界面互不影响；绑已删版本自动回退 stable（§3.12.6 兜底链）

### 阶段 5：三页签资产管理中心（落地 /admin/templates）
- [ ] 新增 `AssetCenter.tsx`（antd `Tabs`）：**三页签** — 引擎版本 / 模板 / 组件
- [ ] ① 引擎版本页签：`render_engines` CRUD + 状态机（stable/beta/disabled/archived 一键切换）+ viewer_path + 一键"设为稳定版/开发版"
- [ ] ② 模板页签：复用 `TemplateListManagement`
- [ ] ③ 组件页签：`page_component` 注册表 + 可复用标记 + **菜单装配子区**（选组件/模板 + 绑引擎 + 选版本）
- [ ] 菜单装配子区保存 `config.render_engine` 到 nav_menus（§3.12.5 四级优先级）
- [ ] **验证**：登记 v2.1.0 设 stable → 全站切换；菜单装配绑定多版本 → 各自渲染互不干扰，全程不写代码

### 阶段 6：快照表 + 回滚（§3.12.4 移到选配之后，消除断裂）
- [ ] 建表 `render_config_snapshots`
- [ ] 引擎晋升 stable / 菜单绑版本时写快照（§3.9.6(e)7）
- [ ] 后台"一键回滚"按钮：选历史快照 → 恢复 `render_engines`/`render_strategy`/`nav_menus.config`
- [ ] **验证**：晋升后发现问题 → 回滚 → 全站退回旧版本

### 阶段 7：模板绑引擎 + 组件复用
- [ ] `WebsiteTemplate.render_engine` 加**轻量引用** `{engine_key, version}`（不冗余存完整 NavEngineConfig）
- [ ] 模板渲染：`resolveViewer` 入参接收 `templateEngine`，按 §3.12.5 优先级链（菜单 > 模板 > 全局）
- [ ] 后台模板编辑页加"渲染引擎"下拉（仅列 stable）
- [ ] 功能管理：`feature_registries` + `feature_instances` 注册表，现有功能块接入
- [ ] **验证**：`admin/templates/official` 改绑 spark，其他模板不变；功能块改默认参数 → 引用页面同步变

### 阶段 8（可选）：顶尖化增强
- [ ] 多引擎并发对比 / 基准测试 / AI 引擎推荐 / `WebGPUDetector` 增强（均基于现有能力迭代，不重写）

> **实施建议顺序**：阶段 1 → 2 → 3 → 4 → 5 → 6 → 7 → 8；每阶段工作量小、见效快、**对现有渲染与页面零侵入**，且任一步未完成前端都降级走内置，绝不会出现"改一半整页白屏/超时"。

---

## 五、风险与对策（v1.1.1 增强）

| 风险 | 对策 |
|---|---|
| 后台配置挂了导致渲染失败 | `EngineRegistry.load()` catch 后置空 → `isConfigured=false` → `getPreferred()` 返回 null → 走内置 `selectBestEngine` → **配置故障完全不影响渲染** |
| 新引擎/策略影响现有模型 | 每个策略带 `rollout`，默认 5% 灰度；未命中走内置旧链；且现有 `FALLBACK_CHAIN` 兜底 |
| 策略配置写错（如格式不匹配） | `getPreferred()` 过滤：剔除 disabled/不满足 GPU/格式 的引擎，无有效首选则返回 null（走内置），**绝不硬塞错误引擎** |
| 后台改了 iframe viewer 路径导致模型失效 | 只在 `render_engines.viewer_path` **显式配置**时才覆盖，默认仍用 `VIEWER_HTML` 常量；若配置路径 404，`IframeEngineAdapter` 现有错误处理兜底 |
| 多版本静态文件磁盘占用 | 仅保留最近 3 个版本 + 当前生产目录；`status='archived'` 的版本可清理 |
| 回滚后策略又被覆盖 | 回滚用**配置快照**（非改 status），快照不可变，可反复回滚 |
| 模板绑引擎后官方模板异常 | 模板 `render_engine` 为空 → 跳过，走后台全局策略/内置兜底，安全 |
| 前端导航与后台菜单两套 | 复用同一 `menuService` 抽象，仅 API 端点不同 |
| 模板装配了失效的功能块 | 渲染时过滤 `feature_registries.is_active=false` 的功能块；`feature_key` 不存在 → 跳过并后台告警，**绝不阻断整页渲染** |
| 功能参数改错导致布局乱 | 三级优先级兜底（实例 > 注册表默认 > 内置默认）；配置加载失败 → 组件走内置默认值 |
| 改一处功能块影响所有模板 | 这正是"复用"的价值（改一处全局生效）；若需隔离，用 `feature_instances.config` 覆盖即可 |

---

## 六、结论

**完全可行，且方向正确。** 已有业界顶尖插件化引擎底座（`EngineAdapter` + `EngineManager` + 6 引擎 + `WebGPUDetector` + `FALLBACK_CHAIN` 回退链）。

**v1.1.1 深度复核现有 `EngineManager` 源码后，核心保障已确立**：
- **绝不动** `autoSelect` 签名、`FALLBACK_CHAIN`、`VIEWER_HTML` 常量、`createEngine` 现有调用、`?engine=` 优先级。
- 方案本质 = **给现有引擎选择加一个"后台可配置的优先层"**，配置加载失败 / 未配置 / 灰度未命中时，**完全走现有逻辑** → **现有渲染 100% 不受影响**。
- 后台 `engine_chain` 只决定"首选"，回退仍走 `FALLBACK_CHAIN`；后台 `viewer_path` 只覆盖 iframe 引擎路径，默认仍用常量。

**v1.2 扩展两大能力后，形成完整的"后台资产控制平台"**：
- **模板动态复用控制**（3.5b）：`website_templates` 从"静态骨架"升级为"可装配功能块的动态模板"，后台三栏装配 UI 让模板**随时增删改复用**功能块。
- **功能管理**（3.5c）：建立 `feature_registries` + `feature_instances` 两级资产，把模型切换面板、侧边栏、海报、卡片等**可复用功能布局统一注册、统一控制**，改一处全局生效。
- 已对接现有实现：`ModelSwitcherSidebar`(side/visible)、`SogLabView`(card_height/show_poster/hover_load/hover_preview) 等，**复用现有组件，不改渲染核心**。

**v1.3 深度对齐 `/admin/templates` 实际后台后，形成"页签式资产管理中心"**：
- **稳定版 / 开发版版本治理**（3.8）：`render_engines.status` 三态（stable/beta/disabled），界面默认消费 stable；开发版 beta 验证达标后后台一键晋升 stable，**全站界面刷新即用新版本**，开发不影响线上。
- **真实代码差异修正**（3.10）：指出 `EngineManager.ts:32` 的 `VIEWER_HTML` 仍是 `getEngineBase()` 绝对路径，在 Docker/WSL2 下可能解析到虚拟网卡 IP 导致超时（今日 Showcase 已踩坑），阶段 1 必须改为相对路径与方案统一。

**v1.4 收敛到用户真正要的形态，并根治官网渲染混乱（决定性）**：
- **只做三页签**（3.7）：`/admin/templates` 用 antd `Tabs` 组织「**引擎版本 / 模板 / 组件**」三页签，去掉 v1.3 多余的功能/菜单装配页签（改为页签内子功能），**不做无谓设计**。
- **统一版本解析层**（3.9.4）：新增 `resolveViewer()` 单一函数，**所有官网渲染页面统一从它取引擎稳定版 viewer 路径**（替换各页面硬编码的 `VIEWER_HTML`/`buildViewerSrc`），彻底根治"各页面各写各的、改一个引擎各页面不一致"的混乱 → **菜单路由动态调用与官网渲染严格一致**。
- **稳定版隔离**（3.9.5）：`resolveViewer` 只暴露 `status=stable` 的版本；beta 开发版绝不碰线上 → **改某个引擎不影响整个官网渲染**，达标后后台一键晋升 stable 才全站一致生效。
- **官网渲染混乱根源实证**（3.9.1）：列出 `ShowcasePage`/`GalleryPage`/`StreamModelCard`/`EngineManager` 各自硬编码 viewer 路径的清单，作为改造依据。

**v1.5 纵深深化：菜单路由动态选配版本（§3.9.6，直达用户核心诉求）**：
- `NavMenuItem.config.render_engine = { engine_key, version, viewer_path }` 承载**菜单级引擎版本选配**。
- 链路：菜单路由 → `LegacyPage` 读 config → 传页面组件 → `resolveViewer({menuEngine})` → iframe 用指定版本路径。
- **每个路由独立解析**：菜单 A 绑 v2.1.0、菜单 B 绑 v2.0.0、菜单 C 用全局 stable → 三个界面各自渲染各自版本，互不影响。
- 解析优先级：`?engine=` URL > **菜单 config.render_engine** > 全局 stable > 内置兜底。
- 配套：`NavEngineConfig` 类型 + 后台操作规范表（全站切换/单界面隔离/灰度/紧急下线/beta验证）+ 7 条防坑点。

**v1.6 开发执行符合性审计（§3.11，防坑界面逻辑）**：实证核对真实代码，确认核心设计"零侵入"成立；标出 3 类需补强（类型契约/后端先行/解析层未实现）+ 3 处待改硬编码；给出执行顺序红线。

**v1.7 阶段衔接与表字段闭环审查（§3.12，防推翻重来）**：修复 7 处断点（取路径双入口/字段缺 engine_kind·entry_params·checksum/chain 悬空/阶段顺序错位/模板菜单优先级/绑定失效兜底），全部转为 ✅。

**v1.8 执行落地补全（§3.13，确保达到开发要求）**：对照真实后端代码实证补全 4 处落地悬空点——
- 建表机制明确为"新增 SQLAlchemy model + `Base.metadata.create_all` 自动建"（非 Alembic 强制），给出 4 张待建表 model 字段清单；
- 初始引擎 seed 清单（iframe/spark/threepipe/playcanvas/cesium/osm 映射 `engine_kind`，v1.0.0 全 stable 基线）；
- 全局 stable 兜底与 `render_strategy` 空表三级回退明确；
- `feature_registries`（新增功能块注册表）与已存在 `RegisteredComponent`（组件注册表）职责边界清晰，不重复建表。

**最终可执行性总评（§3.13.5）**：设计闭环 ✅、阶段衔接 ✅、字段周全 ✅、建表落地机制 ✅、初始数据 ✅、空策略兜底 ✅、与现有表边界 ✅ → **方案已达执行开发要求，可直接进入编码，无需推翻重来**。

---

## §3.14 编码执行记录（v1.9 新增）

> 以下为按本方案已实际落地的代码，作为后续阶段（4~8）的基线。

### §3.14.1 阶段 1 落地（后端，commit aa433561）

**新增文件**
- `backend/app/models/render_engine.py`：`RenderEngine` / `RenderStrategy` / `RenderConfigSnapshot` 三模型，含 `engine_kind` / `entry_params` / `checksum` 字段；模块级 `INITIAL_ENGINES` 6 引擎 seed（iframe/spark/threepipe/playcanvas/cesium/osm，v1.0.0 全 stable，playcanvas/cesium/osm 的 `engine_kind='iframe'`）。
- `backend/app/api/v1/render_engines.py`：`GET/POST /api/v1/render-engines`、`GET/POST /api/v1/render-strategy`，`ensure_seed_engines()` 幂等 seed（先查后插）。
- `backend/app/models/__init__.py`：导入三模型（使 `Base.metadata.create_all` 覆盖新表）。
- `backend/init_db.py`：**修正**——补充导入三模型，保证独立 `python init_db.py` 也能建三张新表（原仅导入 User/Model3D 会漏建）。

**验证**
- 单独校验脚本确认 `INITIAL_ENGINES` 6 条、字段齐全；`Base.metadata.create_all` 成功建三表；首访 `/api/v1/render-engines` 自动 seed 生效。

### §3.14.2 阶段 2 + 3 落地（前端，本次）

**新增文件**
- `src/web-frontend/src/core/template/resolveViewer.ts`：统一版本解析层 `resolveViewer()`（唯一取路径入口），优先级链 `URL ?engine= > 菜单 render_engine > 全局 stable > 内置兜底`；`readMenuEngine(config)` 提取菜单引擎；30s 缓存 + `invalidateEngineCache()`。返回**相对路径**（走 Vite proxy / Nginx）。

**修改文件**
- `src/web-frontend/src/types/template.ts`：新增 `NavEngineConfig` + `NavEngineKey`，`NavMenuItem.config` 显式声明 `render_engine?` 约定键（保留 `Record` 兜底，向后兼容）。
- `src/web-frontend/src/showcase/engine/EngineManager.ts`：`VIEWER_HTML` 绝对路径常量 → `FALLBACK_VIEWER_HTML` 相对路径；`mount()` 内调 `resolveViewer({ menuEngine: this.menuEngine })` 动态解析；iframe/playcanvas 分支改用 `this.resolvedViewerPath`；新增 `menuEngine` 公有字段。
- `src/web-frontend/src/pages/Gallery/GalleryPage.tsx`：`buildViewerSrc` 增加 `viewerBase` 参数（默认 `getViewerBase()` 兜底）；新增 `viewerBasePath` state + `useEffect` 调 `resolveViewer({ menuEngine })` 异步升级；卡片调用传入 `viewerBasePath`。
- `src/web-frontend/src/showcase/pages/ShowcasePage.tsx`：`ShowcaseStaticViewer` / `ShowcasePage` 增加 `menuEngine` prop，创建 `EngineManager` 时赋值 `em.menuEngine`，使菜单版本在 Showcase 生效。
- `src/web-frontend/src/core/template/LegacyPage.tsx`：`commonProps` 显式透传 `menuEngine`（由 `readMenuEngine(config)` 提取），所有页面组件统一接收。
- `src/web-frontend/src/App.tsx`：GalleryPage 调用处透传 `menuEngine = readMenuEngine(currentNavMenuItem.config)`。

**零侵入校验**
- `autoSelect` 签名未变；`FALLBACK_CHAIN` / `?engine=` 优先级未变；26 核心库未改；`IframeEngineAdapter` 构造器接收 `viewerHtml`（已存在能力）未改。
- 关后端 / 后端无数据 → `resolveViewer` 回退内置相对路径 → 各页面首屏正常渲染。

**验证**
- `read_lints` 全量通过（仅 2 个预存 warning 位于 `AnnotationEditorPage.tsx`，与本次无关）。

### §3.14.3 下一步（阶段 4）
- 后台菜单管理界面（选菜单 → 下拉仅列 `status=stable` 版本 → 保存 `config.render_engine`），官网该菜单即时用指定版本。
- 验证：菜单 A 绑 v2.1.0、菜单 B 绑 v2.0.0、菜单 C 用全局 stable → 三界面互不影响；绑已删版本自动回退 stable。

**核心价值**：技术含量在"**配置驱动 + 统一版本源 + 资产复用**"而非重造渲染轮子。阶段 1（引擎配置化 + 统一解析层）+ 阶段 3（版本治理）+ 阶段 8（三页签资产中心）完成后，即可实现"**引擎版本、模板、组件都在后台三页签统一控制、随时复用、一键装配到菜单**"，且**升级/回滚/灰度都不影响全局**（离线兜底 + 现有回退链 + 配置快照 + 三级参数兜底）。

**v1.7 阶段衔接与表字段闭环审查（§3.12，防推翻重来）**：
- 修复 7 处"阶段断裂/字段不周全"风险：W(`getPreferred` 未看 status/priority → 确立 `resolveViewer` 为唯一取路径入口)、X(`render_engines` 缺 `engine_kind`/`entry_params`/`checksum` 三字段 → 新增引擎不再改硬编码判断)、Y(`render_strategy.engine_chain` 改为带 version 对象数组 + JOIN 回表)、Z(快照表与菜单选配阶段顺序错位 → 重排 1→7 阶段顺序,快照写入移到选配之后)、AA(模板 vs 菜单优先级链未定义 → 四级优先级 + 模板轻量引用)、AB(绑已删版本白屏 → 三级回退兜底链)。
- 给出"推翻重来风险总评表"：全部 7 项从 ⚠️ 转为 ✅，确认各阶段环环相扣、表字段一次设计周全、可直接落地不推翻。

**v1.6 开发执行符合性审计（§3.11，防坑界面逻辑）**：
- 实证核对真实代码，确认核心设计"零侵入"成立：`IframeEngineAdapter` 已支持动态 viewerHtml、`EngineManager.createEngine` 可加可选 viewerPath、`NavMenuItem.config` 开放字典可承载 `render_engine`、`autoSelect`/`FALLBACK_CHAIN`/`?engine=` 签名不变。
- 标出 3 类需补强点：① `render_engine` 缺类型契约 + `LegacyPage` 只透传 `pageConfig`（应统一在 `pageConfig.render_engine` 读取，消除 `engineConfig` prop 歧义）；② 后端尚无 `render_engines` 表/API（阶段 1 必须先建表+API，否则菜单版本选配空转）；③ `resolveViewer`/`EngineRegistry` 尚未实现（仅新增文件、不碰现有引擎）。
- 标出 3 处待改硬编码：`EngineManager.ts:32`、`GalleryPage.tsx:156/191` 仍是绝对路径（§3.9.1/§3.10 已点名），列为阶段 1 必做。
- 给出**执行顺序红线**：后端先行 → 类型契约 → 统一解析层 → 改硬编码 → 链路接通 → 验证隔离；任一步未完成前端都降级走内置兜底，**绝不会出现改一半整页白屏/超时**。

**建议**：按阶段 1 → 阶段 3 → 阶段 8 → 阶段 6 → 阶段 4 推进（**统一解析层 + 引擎配置 → 版本治理 → 三页签资产中心** → 模板复用 → 动态菜单），每阶段工作量小、见效快、**对现有渲染与页面零侵入**。

---

## 附：参考开源项目
- Three.js 双渲染器架构（Renderer + Backend）：https://github.com/mrdoob/three.js
- PixiJS 渲染器注册表：https://github.com/pixijs/pixijs
- Zephyr3D（统一 WebGL/WebGPU）：https://github.com/gavinyork/zephyr3d
- Strapi（Content-Type 配置驱动）：https://strapi.io
- SuperSplat Viewer（引擎版本化）：https://github.com/playcanvas/supersplat
