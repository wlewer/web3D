# MEMORY — 跨会话长期事实（CodeBuddy 必读）

> 每次会话先读本文件 + 最新 daily log + 总纲 `docs/项目执行总纲/项目执行框架总纲-v2.1.md`。
> 结束前在当天 `YYYY-MM-DD.md` 末尾追加「## 交接记录」。
> ⚠️ `.codebuddy/memory/` 已被 `.gitignore:171` 忽略（2026-09-19 实测）：**新建的** daily 文件不可追踪（如 `2026-09-19.md`）；但**早于该规则已跟踪**的文件（`MEMORY.md`、`2026-09-18.md` 及更早）仍是跟踪态，可正常 `git add` 指定文件提交。批量 `git add .codebuddy/memory/` 会因含未跟踪的忽略文件而整体报错 → 请**按文件名逐个 add**。

## 技术栈与目录
- React18+TS5+Vite5+AntD5+Zustand + 多引擎 3D + FastAPI/SQLAlchemy2.0 async；dev=SQLite，prod=PostgreSQL。
- 引擎：iframe(SuperSplat/PlayCanvas)、spark(npm,3DGS)、threepipe(npm,网格)。
- 模型库 `web3D/models/`；AI 权重 `backend/models/`。静态：`/app/**`→`backend/static/`；`/static-models/**`→`models/`。
- Node 转换 `services/splat-convert-service/`(3001)；OpenSplat 真源 `models/opensplat/`。Python `.venv312`。端口：前端5173/后端8000/Node3001/手机8090。

## 铁律
- 前端：`apiConfig.ts` 动态解析地址禁硬编码 IP；改 `src/web-frontend` 后 `tsc -b` 零红线；npm 走根 `.npmrc` npmmirror。
- 后端：fs 路径走 `model_path.get_project_root()`(受 `PROJECT_ROOT` 覆盖)禁写死绝对路径；DB 只存环境无关 URL。
- 用户偏好：蓝色调 `#3b82f6`；爱实际跑通+截图验证；数字孪生底座禁自研渲染复用开源。
- 配置 UI 偏好(08-29)：吸顶操作栏+内容可滚、两列自适应网格铺满、长说明 Tooltip、标题短、去冗余装饰。
- **根目录卫生(09-03,零容忍)**：禁在根目录建临时文件/截图/脚本/备份；一律 `tests/artifacts/` 或系统 tmp，用完即删；误建立即清理复盘。
- **官方套件版本(09-03)**：真相来自代码 `official_repo_probe.py` 自动探测（`src/<repo>` 真源，`vendors/` 只读副本已 gitignore）；升级=更子模块指针→`GET /api/v1/official-repos` 同步→`GET /official-repos/verify` 确认 `in_sync`；手改 version 必漂移。`.gitmodules` supersplat-viewer 设 `update=none`。

## 端口与开发环境
- 跑 dev 前确认 8000=原生后端(`.venv312 uvicorn`)非 `web3d-backend` 容器(卷指向 `release-offline/backend`，两套资产)→共存 404。修复 `docker stop web3d-backend`。
- 一键启动：根 `启动本地开发.bat`(清残留→后端→Node→手机→前端)。后台登录 `/admin/login`(admin/Admin123456)。API docs `/docs`。
- ★ Vite `/api` 代理必带 `ws:true`，否则 WS 握手失败静默降级 mock。生产 nginx `^~ /api/` 已带 Upgrade。
- `getApiBase()` 默认空串=同源代理；仅配 `api_base_url` 走直连。

## 空间标注内核(08-30,最高优先级)
- 底座 viewer26 原生标注内核 + React 业务层(不引第三方库)。资产 `m04-annotations.js`+`m09-pick.js`(表面拾取世界坐标+法线)+`m12-entry.js`(消息桥)。
- `model_annotations` 表(data JSON+键列双轨)；端点 GET/PUT/POST/DELETE `/api/v1/models/{model_id}/annotations`(写鉴权,replace 单事务 upsert+软删)。
- 待扩展：热点图标/tooltip 模板/传感器叠加/设备树 flyTo/外景地理配准(上+Y/北-Z/米)+指北 gizmo。分析 `docs/annotation-reference/ANALYSIS.md`。

## OpenSplat / 模型治理
- 进度真源 `opensplat_tasks` 表；`_pump` 每 1s upsert(`int(step/total*100)`)。
- 孤儿清理 `scripts/cleanup_orphan_models.py`(--dry-run)；DB 中文路径 URL 编码须 `urllib.unquote`。定时「冗余文件清理」周日3:00 `--apply --retain-days 30`。

## 部署体系(离线闭环)
- 打包 `build-offline.bat`→`release-offline/`；`deploy.bat` 从 `release-offline/` 顶层运行；`build-backend-only.bat` 重建后端镜像。
- 后端底座 `web3d-opensplat:cpu`(ubuntu22.04/py3.10)；ENTRYPOINT=uvicorn；`PROJECT_ROOT=/app`；root 运行。
- nginx 前缀 location 加 `^~`；`web3D/backend/` 与 `release-offline/backend/` 双副本改一处同步另一处。

## supersplat-viewer26 二开
- `index.js`→`mods/` 13 文件；权威源 `backend/static/supersplat-viewer26/index - 副本.js`。
- ★ 铁律：定制版只 `loadGsplat`，仅渲染点云/3DGS(PLY/SPZ/SPLAT/KSPLAT/RAD/SOG/streaming)，不支持 GLB/GLTF/OBJ/STL；网格走 threepipe/spark，勿送 iframe 否则黑屏。

## img2threejs 铁律
- LLM Agent 工作流+纯 Python stdlib(CPU)确定性脚本，非 NN。需视觉大模型(qwen-vl-max/gpt-4o)；落 backend `img2threejs_service.py`+`api/v1/img2threejs.py`+前端沙箱。

## 手机端拍摄指引(09-01,纯 Web 路线)
- KPI：一次拍的视频后端抽帧凑够合格帧跑通 COLMAP。素材标准唯一权威 `backend/app/api/v1/media.py`：相邻帧 SSIM<0.92、拉普拉斯方差≥100、angle_step=20°、rotation_period=8s、min_frames=8。
- 覆盖球 Three.js Icosphere(`www/vendor/three.module.js`)落 `www/video-guide.html`；采集 getUserMedia+Canvas(160×120)+DeviceOrientation(iOS 需 requestPermission)。
- 安卓打包：`npm i`(npmmirror)→`npx cap sync android`→`gradlew assembleDebug`(ANDROID_HOME=C:/Android/Sdk；`~/.gradle/init.gradle` 阿里云 Maven)。清单声明 CAMERA/RECORD_AUDIO。必须走 APK WebView(`http://localhost` 安全上下文)，勿手机浏览器开 `IP:8080`。
- 已落地：coverage-engine 数值对齐后端(Laplacian 零误差/SSIM skimage 偏差<0.02)、`STD` 冻结、上传 `POST /extract-frames`(multipart `files`,mode=angle)+轮询 `/tasks/{id}`、防纯旋转(`turned&&!moved`)。验证 `tests/ssim_reference.py`+`coverage-engine.test.cjs`+`video-guide.smoke.cjs`。
- 坑：根 `package.json` type:module→node 用 `new Function('module','window',code)` 沙箱(别把 document 作形参)；`prevBuf` 须独立拷贝不可指 `this.gray` 否则 SSIM 恒 1。

## 训练算力与硬件选型(09-04)
- 主路线：本地台式机 CUDA 训练 + 云端 AutoDL RTX4090≈2.68元/时弹性。必做前提：`Dockerfile.train` 升 CUDA 版 OpenSplat 镜像。
- GPU：5060 Ti 16GB≈甜点(勿买 5060 8GB OOM)；5070 Ti 16GB 进阶；5080/5090 过剩。原则=钱砸显存。
- 机型红线：商务/全能本(ThinkBook 等)≠训练机(轻薄散热限满载降频)；一台全包须游戏本/台式机。Ultra7≥i9-HX 性价比好，CPU 占比<5% 别过度投。
- 4D 前瞻：需 24GB+ 显存，笔记本基本无解→为 4D 留路只能台式机(4090/3090/5090 可换卡)。Mac 统一内存只利于 LLM，3DGS 靠 CUDA，OpenSplat CUDA 优先 Mac 跑不了原管线。

## 多机编排(09-04)
- 一台控多台=任务队列 Worker 化：主控写任务→队列→Worker 拉取→回传。雏形 `opensplat_tasks`+`_pump`+subprocess。新增 GPU 机=起 Worker 自动接入。
- 配套共享存储：SMB/NAS 或 MinIO/OSS。工具 n8n/Airflow。AI 眼镜采集仅快速预览，正式建模仍手机/相机。

## 易踩坑(09-11)
- `fetchPublicModels` 两同名不同形状：Gallery 版返回列表信封 `{data:[],total,...}`；modelService 版返回裸数组。取列表兼容：`Array.isArray(resp)?resp:resp?.data??[]`。历史事故：标注编辑器 `loadModels` 只判 `Array.isArray` 且导入 Gallery 版→`list` 恒 `[]`→永远「未选择模型」。
- `metric_series_service.query_series` 有默认时间窗，很早时间点返回空；断言存在性用 `select(MetricSeries)` 直接计数。
- `purge_old_metrics` 无 `tenant_id` 必须显式 `allow_all=True` 才全量，否则 ValueError；API 对无租户非管理员 403。

## 标注编辑器 UI 规范定位(09-15,重要)
- **视觉基准 = 山海鲸 HTML 设计稿**（`docs/08-项目管理/3D标注编辑器/images/html/` 两份）。用户判定现有 V2 React 视觉风格"完全不符合要求逻辑"，UI 需对齐 HTML 观感（深色三栏山海鲸风）。
- **逻辑基准 = v1.0 方案**（3D 世界坐标 + 插件化 schema + 渲染分工），不可因视觉套 BI 壳而违背。
- **原则：视觉照 HTML、逻辑照方案、操作更简便**。HTML 中 BI 冗余必须删：语音播报/响应式布局/代码Tab/2D屏幕坐标(W/H/X/Y，改 X/Y/Z 世界坐标)/顶栏 项目·数据·操作·3D 菜单。
- 已产出规范文档：`标注编辑器UI设计规范-优化后-v1.0.md`（结构+字段+交互清单+取舍表+验收）。后续 React 开发以此文档为唯一 UI 基准。

## 内容形态与数据融合水位(09-17,权威评估)
- 评估文档：`docs/03-技术文档/场景标注与数据内容融合技术方案-v1.0.md`。六维：数据模型 A / 画布交互 A / 巡航 A- / **内容表达 C** / **数据动态 D(底座 B+)** / 发布治理 C。
- **两条标注血统并行**（勿混淆）：①模型级 `annotation-editor-v2`（`model_annotations` 表 + 插件 registry + media/数据屏）；②场景级 `scene-composer`（`scenes` 表 + SceneManifest v3 + showroom 消费）。新能力**只在场景线实现一次**。
- **数据底座已齐但未接**：`twin_datasources`/`datasources.py`、`/api/v1/dashboard/frames`(需登录)、`WS /api/v1/dashboard/ws`、`ws_hub`(进程内)、`binding/useBindingData`+`core/ws/bindingWsClient`、`dashboardWidgets`(6图表)+`ChartBlock`、`dashboard_layouts`、`twinEventBus`、`screenRenderer`(3D世界坐标ECharts)。**匿名展厅取数=硬阻塞**→需服务端白名单代理 + `publish_token`。
- **视频**：viewer26 内核已有贴墙媒体 mesh 池（`m12-entry.js`，`media:upsert`，每帧 `texture.upload()`），但 `annotationTypeSchema` 未注册 media 类型。媒体文件必须走 `/app/...`（`/static-models` 白名单中间件不含 mp4/webm，`main.py:57-59`）。
- **3DGS 不写深度缓冲 → 无法投射真阴影**：融合观感只能靠假影贴片 + 底模采样 envMap（PMREM）。
- **架构拍板**：单上下文（Base3DViewer = Three+Spark 同上下文）；doc1「父层 Three+OrthographicCamera 双层」作废（与 doc4 iframe 铁律冲突）。
- 发布治理范式：照抄 `pages/page_versions`（`models/page.py:66-94`+`pages.py:186,214`）补场景版本历史/回滚；场景现仅单 `published_manifest` 快照。
- `@ant-design/icons` 本版本无 `ChevronLeft/RightOutlined`（用 `LeftOutlined/RightOutlined`）。

## 场景编辑器右栏铁律(09-18,用户否决后确立)
- `RoomPanel` 右栏**只能有两个页签**（默认机位 / 自动巡航）：AntD Tabs 在这两个已占满宽度，**再加第三个页签会被折叠进 ··· 溢出菜单**，直接遮挡「自动巡航」→ 用户判定为不可接受回归。面板类编辑入口一律另找位置（独立抽屉 / 左栏 / 工具栏）。
- **用户不接受「HUD/DOM 浮层式伪 3D」**：场景内数据面板必须真 3D 世界坐标贴片（CanvasTexture→Plane 路线，见 `docs/03-技术文档/场景标注与数据内容融合技术方案-v1.0.md` §11）。UI/交互方案须先出原型确认，别直接写实现。
- 对**真实场景**做写入型验证后必须回滚；优先用一次性临时场景（发布校验可能 400 中断脚本，导致脏数据残留——09-18 已踩）。

## 场景发布口径与数据现状(09-19)
- **发布阻断真源** = 后端 `backend/app/services/scene_manifest.py::validate_for_publish`，只拦 4 类：缺房间 / 无商品 / 未落热点 / 编号重复（文案缺失不拦，避免运营被卡死）。
- 前端同口径实现：`scene-composer/types.ts` 的 `HealthIssue.publishBlocking` 标记 + `publishGate()` 分流（blocking→发布前就地拦下并切右栏「场景体检」；前端独有项如「引用已删模型」只做二次确认，避免前端比后端严）。**改任一侧必须同步 `publishGate.test.ts`**（口径漂移防线）。
- **端到端验证已通过**（09-19）：真实公网数据源 → 面板 → 发布 → **匿名 `?pt=` 令牌取数拿真实值（fallback:false）**；临时场景/数据源用完即删。
- **场景数据现状**：`大佛寺空间`(ad221af8…) = room + 4 实例，可作验证供体；`画板 5` / `郴州别墅` **DB 实例为 0** → 直接点发布会 400「场景内没有商品实例」，需先补商品。

## 实体下钻契约(S3.5, 09-19)
- 链路：商品 `info.entityId`（运营填设备编号）→ 快照 `products[].entityId`；面板 `binding.entityScope='selected'` → 展厅点商品时 `panel-frame?entity_id=` 带选中商品实体取数（实测 67ms << 2s 验收）。
- 安全：匿名端点只对 `entityScope='selected'` 面板放行 `entity_id`，且**必须命中快照商品 entityId 白名单**，越权静默忽略回退默认作用域（不 4xx 不白屏）；字符白名单单一真源 = 后端 `is_safe_entity_id` / 前端 `isSafeEntityId`（同规则两份实现，改名需双侧同步）。
- **坑**：①本地 uvicorn（`.venv312` `python -m uvicorn app.main:app --host 0.0.0.0 --port 8000`）**无 `--reload`** → 改后端必须重启进程才生效；②展厅 `ShowroomPage` 的 products/panels 是**字段级重建 memo**——新增契约字段漏一行就静默丢字段（notes/resource/entityId 三次踩坑），新字段必须全局搜重建点。

## 面板贴墙放置(S3.6, 09-19)
- **放置语义**：`pickPoint`（GPU 深度拾取）现已返回**深度邻域估计的表面法线**（3×3 双叉积互验 dot>0.9，失败=无 normal）；`types.panelPlacementFromHit`：墙面→法线对齐+外移 2cm、地面/顶面→竖直+抬升半高、无表面→面向相机（旧行为）。`panelYawOfNormal` 与 `panelNormalOfYaw` 互逆。
- **为何重要**：此前面板一律「面向放置时的相机」→ 侧墙面板垂直悬浮、随视角摆（用户报"不融入空间"）。**存量面板仍是旧朝向**，需重放或检查器手调；P2 备选「重新贴墙」按钮。
- **教训**：`PickResult.normal` 能力早已存在（热点系统在用）——同一拾取器的能力必须对所有消费方对齐。

## ★ 场景世界尺度任意 + 面板防线全套(S3.14~S3.23, 09-20/21 定案)
- **场景世界尺度任意（最重要）**：实测茶馆=**±0.5m 微缩**（巡航环 ±0.4m、机位 (0.37,0.24,0.41)）——**禁止硬编码人类尺度**。已自适应：面板尺寸域 [0.05,6]（渲染器/resolveWidthM/sanitize/检查器四处同步）、安全域=底模包围盒+2m（sceneBoundsRef，退化退回 ±30）、软影地面=底模包围盒最低点（renderer.setFloorY）。**新增任何"米级"常量前先想微缩场景**。
- **拖面板只动面板=结构性保证**：拖拽期 `oc.update` 置空（OrbitControls 影响相机的唯一通道；enabled 只拦输入不拦 update 内部结算）+ autoRotate 钉死 + 阻尼结清 + **每帧守卫**（guardTick，勿退回 objectChange 触发——31°/1775mm 累积盲区）+ 落点钳制。恢复顺序：先还 update 本体再其它。
- **底模/商品/面板=互相独立的世界对象**：移动底模只动底模（商品不动=设计如此）；「底模带着全场走」=场景组迁移功能（未做，需产品确认）。
- **取证器教训**：每加一条豁免（如 `copy(oc.target)` 恒等豁免）必须评估真凶改走其它方法（`.add`）的盲区——1724mm/帧 曾因此漏抓；`.add` 判定基准=守卫快照位。
- **面板融合三件套已实现**（对照原型 `docs/展厅数据面板-真3D融合-设计原型-v1.0.html` v1.2）：环境光染色（redraw 末尾渐变）+ 地面软影（共享纹理/随锚点/离地淡出/同隐同现）+ Alt 锁 Z/Shift 吸附。未做：hover 描边、双击特写、多屏编排、视频屏。
- **排障工具链**：临时探针（login→GET→读 doc→PUT 修复→回读）放 `tests/*.tmp.py` 用完即删；token 在 `data.access_token`；对象 id 带随机后缀须前缀匹配；**用户编辑中 PUT 会被其自动保存覆盖**——数据修复在用户停止编辑后做。
- **IDE 旧缓冲覆盖（多次发生）**：用户 IDE 开着被改文件时保存会覆盖磁盘 ⇒ **每轮编辑后 grep 关键标记 + 看 tsc 报错行数；提交后 `git show HEAD:file | grep` 复核；构建戳 COMPOSER_BUILD 每次递增并在 UI 可见**。

## 自动化/e2e 铁律(09-20)
- **`/admin/scene-composer` 等 FULLSCREEN_IFRAME_ROUTES 路由运行在 iframe 里**：Playwright 必须先 `page.frames().find(f => f.url().includes(路由名))` 进 frame，再找 canvas/交互——主 frame 找 canvas 永远超时。
- 长跑 nohup 脚本：逐阶段 `fs.appendFileSync` 落盘 + goto/wait 全 try-catch + `page.on('pageerror')`，否则一崩全丢。
- 多个 TC（实例/面板）共存时，**控制互斥（禁 Orbit/Fly）与自愈逻辑必须每把 TC 都对齐**——漏一个就会出现「拖 A 时 B/相机跟着动」的感知 bug。
- **拖拽不变量铁律（S3.8）**：任何 Gizmo 拖拽**只允许改自己的目标**——拖拽开始快照「底模对象 + 相机位姿」，拖拽中/松手任何漂移立即还原并告警（每拖一次最多一次）。~~面板 TC 挂的是不可见 proxy，下一步把 TC 直接挂到面板 mesh 上~~（**已于 S3.9 落地**：面板 TC 挂真实网格，与商品完全同构；S3.10 坐标系/吸附同源；S3.11 起步结清轨道阻尼残量；S3.12/3.13 写入方取证进提示条）。

## ★ 拖拽时「空间自转 / 底模跟着面板移动方位」根因定案(09-20, S3.14)
- **真凶**：`Base3DViewer.tsx` 的 `savedAutoRotateRef` 初值硬编码 `true`（"对齐 prop 默认值 `autoRotate=true`"，但**宿主显式传 `autoRotate={false}`**）；`orbitEnabled` 未传=默认 false ⇒ 环绕效果的 **else 分支**（退出环绕时"恢复 autoRotate"）执行 `controls.autoRotate = savedAutoRotateRef.current` ⇒ **把 false 覆盖回 true** ⇒ OrbitControls **每帧绕 target 匀速自转**（只写相机位置/朝向、**不写 target**）。
- **定量指纹**（识别此类问题的方法）：位移/转角比恒定 = 圆周半径（用户两次 229.7mm/3.97° 与 413.2mm/7.14° ⇒ 均 57.9mm/° ⇒ **固定半径 3.32m 圆周**）+ `目标 0.0mm`（自转不动 target）+ 速度≈0.1°/帧⇒6°/s（3.97°≈0.66s、7.14°≈1.19s）。
- **为何只在拖拽时可见**：渲染循环平时休眠（`wakeAnimationLoop`），拖拽每帧 `objectChange` 唤醒 ⇒ 自转飞快累积。**与面板/商品手势无关**（只是面板有守卫会告警，商品没有 ⇒ 造成"只有面板有问题"的错觉）。
- **两条通用教训**：① **Viewer 组件的 prop 默认值 ≠ 宿主的显式值**——凡是"用 ref/state 快照 prop 以便恢复"的代码，快照初值必须取 **prop 实参**，绝不能用硬编码的默认值（尤其是 `true` 的开关类 prop）；② 排查"某操作导致相机/空间移动"时，先量**位移/转角比**判断是否圆周运动（=自转/环绕类），再查 `autoRotate`/环绕控制器/飞控，而不是查被操作对象的逻辑。
- **保留防线**：守卫（S3.8/3.11 逐帧还原 + 屏幕告警）+ 写入方取证（S3.12/3.13：提示条直接报「方法 + 文件:行号」，未捕获时显式声明"疑为轨道内部状态"）。
- ⚠️ **工作流教训**：**IDE 打开的旧缓冲保存会覆盖已改的文件**（S3.12 的"写入方进提示条"就这样丢过，用户一直看到旧文案）⇒ 改完关键文件后 **必须 `git show HEAD:<file> | grep <关键标记>` 验证提交内容**。
