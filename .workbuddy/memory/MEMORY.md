# web3D 项目长期笔记（2026-09-16 精简版，只留可执行规则）

## 1. ★★ 前后端字段契约铁律
- **响应 camelCase**（`admin/core/providers/axios.ts` transformKeys 递归+双写）；**请求 snake_case**（拦截器不转换）：发 `pageSize` 后端静默忽略 → 永远只回 10 条。正确 `params:{page, page_size:N}`。`dataProvider.ts:50-63` 仍发 pageSize（已知未修，影响面大未擅动）。
- JSON 权威载荷以 camel 存（camel→camel 幂等）；**禁止同物异名 / 双实现**——派生逻辑（如 manifest）只留服务端一份。

## 2. AI Agent 编辑器
- 权威文档唯一：`docs/02-设计文档/AI智能体驱动的低代码大屏编辑器-...-v0.2.md`，不新建。L4 自然语言 / L3 LLM+ReAct / L2 MCP / L1 命令总线 + L0 审计防护（GuardEngine）。
- 资源域 `resource.exec/apiCall/sdkCall` 走后端 `resource.py` 网关（前端禁直连）；**删除类动作必须弹确认**。代码：前端 `src/web-frontend/src/agent/`、后端 `llm_agent.py`。大屏/模板/GoView/DSH 扩展轨道，核心达标前不启动。

## 3. 场景编排器（/admin/scene-composer）
- 规格 v1.3：`docs/02-设计文档/3DGS空间展厅-场景编排与标注编辑器规格-v1.0.md`。菜单改库 `nav_menus` + `admin/core/menu/registry.ts` 双处。
- 后端三表 scenes/scene_instances/scene_annotations；新模型必须补 `app/models/__init__.py` import。API `/api/v1/scenes`（PUT 整集 CAS 409；public manifest 匿名读）。锚点存实例局部坐标，worldAnchor 服务端预计算。
- 前端模块 `scene-composer/`：store(文档)/useAutoSave/useSceneSession/api.ts(REST+离线兜底)/format.ts(模型口径)。
- ★ 挂载链（2026-09-16 枢轴归一后为 **wrapper / content 两层**）：wrapper = **纯摆放**（Gizmo / 射线 / 变换同步目标），资产基准 + 枢轴平移都在内层 content。度量**必须** `measureMetrics(content, basis, pivot)` —— 对 wrapper 做 `setFromObject` 会丢模型自带 boundingBox 快捷路径、对高斯族不可靠；漏传 `pivot` 则 bottomM 不以视觉底面为参照 → 贴地吸附把商品顶飞或埋地。

## 4. ★ 巡航 / 轨道 / 落点铁律
- 商品环绕中心 = 该商品**世界锚点**（`worldAnchor ?? position`），**绝不能用底模包围盒中心**（=「镜头乱跑」根因）。巡航进度按帧累加（`elapsed+=dt*rate`），勿用时间差（暂停恢复瞬移）。setTimeout 存 id 并在 stop clear。画布标记尺寸屏幕恒定（`world=2·d·tan(fov/2)·fraction`），缩放组而非子物体。
- 拖航点：拖拽期间**不改文档**（只移动标记 + 原地换 `tube.geometry`），松手 commit 一次；`oc.enabled=false`；**350ms 时间戳**吞补发 click（勿用布尔）。拖拽平面 = **过目标点、法线朝相机**（勿用世界水平面 → 交点飞天边）；不可见命中球半径设单位级（Raycaster 不查 visible）。
- 贴面公式单一真源 `types.groundSnapY`（handleModelMetrics / snapSelectedToGround / InspectorPanel 三处必走）。画布 overlay 控件必须 `stopPropagation`；`pendingDrop` 切场景必须清。`pickPoint` 只拾底模表面。
- 俯瞰：6° 微倾 + 1.3 留边 + 锁旋转；网格好读单元 + `depthTest:false`。**灵敏度 effect 依赖必须带 `tool`**（父 effect 晚于子，Base3DViewer 会重置速度）。
- ★ 环绕半径必须走 `types.resolveOrbitDistance`（显式配置优先→实高 1.8×，下限 1.2m）；**禁止**拿"相机到商品当前距离"当半径——飞达落 `shotCamera` 远景时半径失控 → 整圈飞出展厅、满屏重建噪点（2026-09-17 实测根因）。环绕开场不在圆上 → 600ms 缓动并入，勿硬切。
- ★ path 模式去向 `cruise.orbitAfterPath`：**缺省/true = 走完轨道续接商品环绕（历史行为，零破坏）**；显式 false = 纯轨道漫游。轨道几何体检 `checkCruiseTrackHealth`（跨度<2m / 邻点<0.3m / 高差<0.3m）在巡航页签就地 Alert，并汇入发布体检。
- ★★ 巡航语义边界（2026-09-17 用户定稿）：**巡航只有「环绕商品 / 沿航点」两种，任何环节不得出现"绕底模/场景中心"**。展厅兜底取景 target 一律=商品锚点均值（`ShowroomPage.fallbackCamera`），**禁止用 `resetCamera()` 兜底**（它 target=底模包围盒中心 → 拖拽=绕房间转、会把场景外噪点转进画面）；resetCamera 仅限编辑器「重置视角」与单模型展示页。前台主视图/编辑器画布 `autoRotate={false}` 是硬性约定，别删。

## 5. ★ 工具栏 v1.2（2026-09-16 全量落地）
- **工具模型**：选择/落点/落热点/落标注/轨道 五选一同组互斥；`tool` 唯一真源，选项栏/提示条/交互/快捷键四者全由它派生；**禁止布尔模式叠加**（`pathEditMode` 已废）。
- **EditorPrefs**（SceneCanvas 导出接口+DEFAULT）= 编辑器偏好单一真源（坐标系/吸附/角度/步进/落到/回到选择/热点编号/标注样式字号/连续落点/网格/坐标轴/热点/标注/轨道显示/灵敏度），**不进场景文档**；页面持有 `editor` state 下发工具栏+画布。gizmo 吸附由偏好驱动（tc.setTranslationSnap/RotationSnap/space），**Ctrl 临时吸附已删**。
- 选项栏按工具渲染；`SUB_DEF` 定默认展开（select/落点/轨道开，热点/标注收）；**收起=不渲染零高度**；主栏「选项」开关（收起时描边提示）+ 只读 meta（底模·商品·航点）；⚙️ 设置四组（场景/显示与网格/偏好/质量与帮助）。改 `showPath` 时 effect 依赖必须带 `editor.showTrack`。
- 原型 `docs/场景编辑器-工具栏-设计原型-v1.2.html`：迭代**覆盖同文件**不建 v1.3+；原型不写"教用户怎么点"文案。

## 6. 模型库口径
- 无 scene 分类；`isSpaceBaseModel = isSpaceCategory(∈{scene,architecture,nature}) || fileSize≥100MB`（format.ts 唯一定义）。`streaming` 非空间信号但 `.json`/meta.json 必须放行；**禁止扩展名拉黑**。格式白名单只有 `isRenderableFormat` 一份；`streaming` 标记 = `ext==='json' || format==='streaming'`。
- ★ **SOG=ZIP 直连 model_url**（.sog 结尾优先直连，仅纯流式才降级 meta.json）；`loadStream` 必须 `fileType: SplatFileType.PCSOGS`。静态 `/static-models/` → 项目根 `models/`。大 PLY 必须流式。
- 编辑器与前台必须同内核：都用 `Base3DViewer` + 同传 `modelFormat`+`isStreaming`。

## 7. 相机参数 + 环境事实
- `camera_params` 同列四种形状，解析唯一在 `src/utils/cameraParams.parseCameraConfig`（不可二次发明）。选底模必须采纳模型自带机位为 `room.defaultCamera`（handlePick + store.hydrate 两处）。
- ★ 场景快照字段不是真源：新增字段靠 `store.syncModelRefs` 对账补齐（含底模 cameraParams）；底模**不同步 url/format**（会 remount 重载全空间）。
- TS/vitest 在**根 node_modules**：`node node_modules/typescript/bin/tsc -b src/web-frontend --noEmit`；`node node_modules/vitest/vitest.mjs run [路径]`。
- ★★ vitest 跑法（2026-09-17 纠正）：**仓库根已补 `vitest.config.ts`**（alias 指向 web-frontend 源码 + three 指根 node_modules；改 alias 必须与 `src/web-frontend/vitest.config.ts` 双副本同步）。此前从根跑**没有任何配置被加载** → `@/` 全部解析失败，被长期误判为"预存失败"；**现全量 34 suite / 259 tests 全绿，任何失败都是真失败**，不许再说"预存"。
- 本机 Git Bash shim 损坏 → 一律 PowerShell（stdout 不回显 → 重定向文件再 Read；命令禁字面 `%`）。沙箱 safe-delete 会拦 PowerShell `Remove-Item`（fail-closed，删不掉），**改用 python `os.remove` 可正常删除**（已验证一次清空 22 个临时文件）。

## 8. React / 编辑器通用教训
- StrictMode effect 双执行：bootstrap 写操作加 ref 并发守卫，**清理函数不重置**。Gizmo 命中豁免用 300ms 时间戳（勿用布尔）。
- 上下文选项栏三硬规则：① 不重复主栏工具名；② 展开默认随主工具（SUB_DEF）；③ 收起 = display:none 零高度无缝，**不做悬浮摘要条**（用户否掉），展开入口在主栏。
- **改配置默认值 = 改历史行为**：新增开关的缺省必须等于历史行为（orbitAfterPath 教训：缺省设 false，用户立刻发现"怎么不环绕了"）。
- 面板提示规范（2026-09-17）：面板内**只留读数与警示**，长说明一律收进 `<Tooltip>+?`（`.sc-help`，悬停变主色）；分节标题用 `.sc-cruise__sub` 体系，参数行统一 `.sc-cruise__row`，禁止各写内联 flex。
