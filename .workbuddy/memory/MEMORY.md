# web3D 项目长期笔记

## AI Agent 驱动编辑器（单一权威文档）
- **权威文档**：`docs/02-设计文档/AI智能体驱动的低代码大屏编辑器-命令总线架构与MCP集成设计规范-v0.2.md`（文档内版本 v0.2.14；我们实际已落地到 v0.2.18 对话框闭环）。**不新建文档**，所有设计维护在此一处。
- **四层 + 横切架构**：L4 自然语言入口 / L3 AI 运行时(LLM+ReAct) / L2 工具暴露层(MCP) / L1 命令总线；**L0 横切**审计与防护（状态机+GuardEngine+日志）。
- **核心诉求（最高优先级，用户反复强调）**：
  1. 自然语言谈话框底座（让用户直接发起动作）
  2. AI 自动调 **CLI/API/SDK 资源库** = 大厂术语 **Tool Set / Function Calling / Tool Use**（统一称 Tool）
  3. 删除类动作**必须弹确认按钮**防误删（L0 GuardEngine 的 confirm/deny）
- **资源工具域 §6.3**：`resource.exec`(Shell) / `resource.apiCall`(API) / `resource.sdkCall`(SDK) 三类 Tool，字段级规格 + 风险分级（read/write/destructive）；前端禁直连，走后端 `resource.py` 网关（防 Key 泄露+沙箱）。
- **大屏 / 100套模板 / GoView** = 扩展轨道，核心达标(Phase5)后启动，不稀释核心方向。
- **DSH(DeepSeek Harness)** = L3 候选增强（Cordis 插件范式），**非核心依赖**，不自底向上替换。
- **代码落点**：`src/web-frontend/src/agent/`（CommandBus/Provider/ReActAgent/CommandRegistry/AgentChatPanel 已 5/5 测试）；后端 `backend/app/api/v1/llm_agent.py`。资源域 adapter 与删除确认 audit 模块**尚未编码**。
- **防偏离纪律（§15.1/§15.6）**：Schema 先行、风险分级拦截、适配器隔离、每步可验证、真实链路验收、QA 验收节点。
- **实施顺序**：阶段0 融合开源 → 阶段1 资源工具域 → 阶段2 删除确认 → 阶段3 3D 编辑器端到端。

## ★ 后端↔前端字段契约铁律（跨模块通用，2026-09-11 实测确认）
- **axios 拦截器实测行为**（`src/web-frontend/src/admin/core/providers/axios.ts` 的 `transformKeys`）：**递归**进入嵌套对象/数组，且**双写**——同时保留原 key 与 camelCase key。`PASSTHROUGH_KEYS`（metadata_json / render_config / product_tags / transform_json）内部结构不递归转 key 名但仍双写 camel 别名。
- **由此得出的新 API 写法**：**后端直接输出 camelCase**。
  - 后端给 camel → 转换器幂等、单写 → 响应体积不膨胀；
  - 后端给 snake → 每个字段生成两个 key → **响应体积约翻倍**。
  - DB 列名仍保持 snake（键列），与输出大小写无关，互不冲突。
  - 前端消费全 camel（`types.ts`），故 camel 直出是唯一既正确又省流量的选择。老接口输出 snake 靠拦截器兜底仍可用，但**新接口不要再这么写**。
- **JSON 权威载荷一律以 camel 存**（如 `scene_instances.data` 存前端对象原样）：camel→camel 幂等，对转换深度不敏感；存 snake 则在不同转换路径下会漂移。
- **禁止同物异名**：同一逻辑字段在前端只能有一种拼写；发现重复实现的派生逻辑（如前后端各有一份 manifest 派生器）应**删掉前端那份改为调服务端**，而不是让两份并存。
- **★★ 请求参数必须 snake_case（2026-09-14 血的教训，方向与响应相反）**：axios **请求**拦截器（同文件 :148）**只加 token，不调用 transformKeys**；key 转换只发生在**响应**侧（:184）。所以：
  - 发 `pageSize` → 后端 `page_size: Query(10)` **静默忽略** → **永远只返回 10 条**（接口 200、无报错，极难排查）。
  - 全库后端**没有任何** `pageSize`/`sortBy`/`sortOrder` 参数，一律 snake_case。
  - 正确写法：`params: { page, page_size: N }`。参考 `ModelList.tsx:339`、`MobileManagementPage.tsx:165`、`OfficialTemplateManagement.tsx:180`、`Model3DPicker.tsx:97`。
  - ⚠️ **已知未修**：`admin/core/providers/dataProvider.ts:50-63` 仍发 `pageSize` / `sortBy` / `sortOrder`（通用 CRUD 层，影响面大，未擅动）。
  - 结论记忆：**响应 camelCase，请求 snake_case**——两句话别记反。

## 3DGS 空间展厅（场景编排）—— 已落地现状
- **权威规格**：`docs/02-设计文档/3DGS空间展厅-场景编排与标注编辑器规格-v1.0.md`（文档内 **v1.3**，含 §11 动态编辑清单 + §12 落地记录）。配套：`3DGS空间展厅-三栏联动交互设计-v2.0.md`（前台界面设计）、`3DGS空间展示与商品热点标注设计方案-v1.0.md`（已标注存储口径变更）。
- **入口**：后台侧边栏「模型管理 → 展厅场景编排」`/admin/scene-composer`，`component_key=SceneComposer`（菜单 DB 驱动 `nav_menus`，需同时改库 + 前端 `admin/core/menu/registry.ts`）。
- **后端三表已建**：`scenes` / `scene_instances` / `scene_annotations`（`app/models/scene.py`，启动幂等 create_all）。⚠️ 新模型必须补 `app/models/__init__.py` 的 import，否则 schema_sync 不建表。
- **API**：`/api/v1/scenes`（列表/新建/详情/PUT 整集保存 CAS 409/软删/发布/manifest 实时/**public manifest 匿名读已发布**）。
- **坐标系**：一切锚点存**实例局部坐标**（米），`worldAnchor` 由服务端预计算派生；变换 = 缩放→绕Y旋转→平移。
- **前端模块**：`src/web-frontend/src/admin/modules/scene-composer/`（store 只管文档编辑 / useAutoSave 管保存调度 / useSceneSession 管场景存续 / api.ts 管 REST+离线兜底）。
- **待办**：**前台三栏展示页尚未开发**（E3 唯一缺口，消费 `GET /scenes/public/{id}/manifest`）；`Model3D` 无 bbox 列；埋墙警告；封面截取。
- **巡航闭环铁律（2026-09-14）**：① 画布标记/虚线尺寸**必须屏幕恒定**（每帧按相机距离重算），固定米数在小尺度 3DGS 场景必然巨大；② `cruise.enabled`=前台巡航入口**总开关**（isCruiseAvailable 消费），速度/循环只是参数；③ 编辑器「添加当前视角」自动 enabled:true，path≥2 未启用时警示+一键启用——防「标完忘启用」断链。
- **React 教训**：StrictMode 下 effect 双执行会让「列表为空→新建」跑两次、同一秒建出两条记录。凡 bootstrap 含**写操作**必须加 ref 并发守卫，且**不能在 effect 清理函数里重置**。

### 模型库实况 + 「空间底模」候选口径（2026-09-14 落库实证）
- **模型库没有 `scene` 分类**。真实分布（137 个）：`other` 38 / **`architecture` 25（均值 570MB）** / `art` 24 / `food` 15 / `animal` 15 / `industry` 10 / **`nature` 8（均值 555MB）** / `vehicle` 1 / `character` 1。真正的空间模型 = architecture + nature + other 里的大件。
- **尺寸断层**：<60MB 92 个（小件），60–100MB 仅 8 个，**≥100MB 37 个（空间扫描）** → 100MB 是干净分界。
- **口径唯一定义在 `scene-composer/format.ts`**：`isSpaceBaseModel = isSpaceCategory(∈{scene,architecture,nature}) || fileSize >= 100MB`，排序「空间分类优先 → 尺寸降序」。实测召回 0 → 51 个。
- **`streaming` 不是空间信号**（6 个流式里只 1 个是空间，其余是蝴蝶/沙发小件）；但 **`.json`/meta.json 必须放行**（是流式 PCSOGS 合法入口）。
- **禁止用扩展名拉黑文件**：曾因一个坏模型（目录已丢失）加 `/\.json$/ 跳过`，误杀全部 json+webp 流式空间模型。坏模型交给加载失败提示兜底，不要一刀切。
- **格式白名单只准有一份**（`format.ts` 的 `isRenderableFormat`）：`api.ts` 曾自建 `RENDERABLE_EXTS` 漏了 `rad`/`ksplat` 与真源分叉。URL 扩展名判定要 `isRenderableFormat(ext) || ext==='json'`（`json` 是流式 PCSOGS 入口，不在 format 白名单里）；无扩展名时退回看库声明 format。
- **`streaming` 标记必须与被选 URL 一致**：`ext==='json' || format==='streaming'`；**不要**用 `!!streamUrl`（stream_url 被否决时选了源文件却标流式，会误导 `familyOf` 的挂载点判定）。
- **编辑器与前台必须同内核**：两边都用 `Base3DViewer` 且同样传 `modelFormat` + `isStreaming={isStreamInstance(...)}` —— 这是「所见即所得」的结构保证，别在一边另起渲染路径。
- **流式资产（json+webp）是标准 PCSOGS v2**：`models/supersplat/<hash>/` 同时含 `output.ply`（源）+ `meta.json`+webp 分片（流式，39 个）。`meta.json` 结构 = `version:2` + `means/scales/quats/sh0[/shN]`，`splat-transform` 生成 —— Spark `SplatMesh({lod:'quality'})` 的标准输入。
- **★ SOG 直连铁律（2026-09-14 悟空血案，已落库修正）**：**SOG = 标准 ZIP 打包格式（Spark 原生 `PCSOGSZIP`），前端直连 `model_url`（output.sog）即可，不许走 meta.json 解包路径**。Spark Worker 只按**扩展名**识别格式——`.json`(meta.json) 不在白名单，走流式必报 "Unknown file type"。
  - `api.ts:toModelRef` 权威规则：`format==='sog' && model_url 以 .sog 结尾` → **优先 model_url 直连**（绕过 stream_url）；仅纯流式模型（无 output.sog）才降级 `stream_url`（meta.json）。
  - `ModelLoader.loadStream` 必须显式 `fileType: SplatFileType.PCSOGS`（Spark 2.1.0 起合法；老注释称 "Invalid file type: pcsogs" 已过时），`url` 保留供解析 meta.json 内相对 webp 纹理。否则 meta.json 流式入口 100% 失败。
- **模型 URL 选择遵循既定约定（修正版）**：场景编辑器/前台统一口径——**有 sog 包的模型用 `model_url`(.sog) 直连；无 output.sog 的纯流式模型用 `stream_url`(meta.json，显式 PCSOGS)**；最后回退 `model_url`。空间级 PLY 0.5–2.2GB 直连必超时，必须走流式/分片（参考 `StreamModelCard:247` / `StreamingTestPage:174` / `AnnotationLayer:14`）。
- **静态模型实体路径**：URL `/static-models/...` 映射到**项目根 `models/`**（不是 `backend/models/`）；`supersplat/<hash>/` 目录同时含 `output.ply` + `meta.json` + webp 分片。

### 本仓环境事实（踩坑记录）
- **TypeScript / vitest 装在 workspace 根 `D:\HBuilderProjects\web3D\node_modules`**；`src/web-frontend/node_modules` 下**没有**它们。跑法：cwd=`src/web-frontend`，可执行文件用根目录的 `node_modules/typescript/bin/tsc -b --noEmit` 与 `node_modules/vitest/vitest.mjs run <path>`。
- 查库实证最省事：直接用 managed Python `sqlite3` 读 `backend/web3d.db`（含 `models_3d` / `scenes` / `scene_instances`）。

### 模型镜头参数 `models_3d.camera_params` —— 取景的单一真源（2026-09-14 落库实证）
- **105/137 个模型有值**，但同一列混着**四种形状**（历史多生产者写入）：
  1. `{position, target, zoom}` — 44 个
  2. `{p, a, d, f, ap, at, cm}` — 28 个（`a`=欧拉角·度，`at:0`/`ap:false` 是**标志位不是 target**）
  3. `{position, angles, distance, fov, mode}` — 26 个
  4. `{position, target}`（无 zoom）— 7 个
- **解析唯一定义在 `src/utils/cameraParams.ts` 的 `parseCameraConfig`**（原为 GalleryPage 内联实现，已抽取）。旧实现只认 ①② 且强制 `zoom` 为 number → **③④ 共 33 个解析失败**。
- 几何约定：前向 `-Z`，`target = position + forward(pitch,yaw)·distance`，`forward = (-cosP·sinY, sinP, -cosP·cosY)`。**不可在别处二次发明**。
- **取景铁律**：选空间底模时必须把模型自带机位采纳为 `room.defaultCamera`——否则引擎自动取景会把镜头怼进点云内部、中栏糊成一团（郴州别墅实测）。采纳点有两处：`SceneComposerPage.handlePick`（新选）+ `store.hydrate`（旧场景自愈，复用 `types.cameraPoseFromModel`）。
- 资产级 `metadata_json.renderConfig.modelTransform` 有 34 个（多为 `rotation:[π,0,0]` 纠正倒立的小件）；模型库查看器与编排器应用**同一个** transform，故机位天然一致，无需为镜头再做换算。
- **★ 快照字段不是真源，新增字段必须靠「模型库对账」补齐**（2026-09-14 血案）：
  场景里存的是 `room.model` / `instances[].model` 的**快照**，新增字段（如本次 `cameraParams`）
  在旧快照里**永远不存在**——在快照上做自愈必然无效。
  正确姿势：在 `store.syncModelRefs(assets)`（SceneComposerPage 拉一次模型库后调用，
  唯一能拿到权威资产的地方）里按 `modelId` 补字段。已扩展到**同时照顾底模**：
  补 `cameraParams` + 补记 `room.defaultCamera`；`silent` 更新后 auto-save 会落库。
  注意底模**不跟着同步 url/format**（底模换 URL 会让中栏 viewer 整体 remount 重载整个空间）。
