# 环绕录制抽帧模块 · 核心维护与开发指南（GUIDE）

> **本文档目的**：给下一个接手维护/开发的 Agent 或工程师一份「一张地图」——模块是什么、每个功能怎么实现、哪些已达商业顶尖级、还差什么、下一步做什么、怎么验收、怎么提交。
> **配套权威文档**：`DESIGN.md`（§0~§24 全程设计留档，按时间序）。本文档是横切视角的导航与路线图，细节出处一律指向 DESIGN.md 对应章节。
> **最后更新**：2026-11-16 傍晚 · §37 全模块 QA 代码审查与真 bug 修复后状态（提交号见 dev-one 最新；权威细节在 DESIGN.md §36/§37）。

---

## §0 30 秒上手（新 Agent 必读）

1. **先读边界**：DESIGN.md **§12**（范围边界：只做「训练前素材生产」，不做训练/SfM/评估）+ **§13**（视觉语义铁律：黄/蓝二色、第三人称视角、开拍入口唯一）。任何新功能先过 §12.2 判定规则，不通过就不做。
2. **再读地图**：本文档 §2（文件地图）+ §3（功能清单）。
3. **跑基线**：按 §7 跑活跃探针确认全绿（当前 **132 断言**，含 §37 新增 qafix_core 7 + qafix_ui 6），再动手改代码。
4. **改完验收**：新功能必须带探针实测（不允许「应该没问题」），通过后更新 DESIGN.md 补记 + 按本文档 §8 提交。

**三条铁律（违反即返工）**：
- ❌ 不改官方核心文件（`vite.config.ts` / `backend/app/main.py` / `package.json`），接线只碰白名单三处且带 `[HONGYANG]`。
- ❌ 不引入新 npm 依赖（three/antd/jszip/@sparkjsdev/spark 全够用）。
- ❌ 素材链路任何环节不得伪造（位姿必须几何真值、metadata 必须随 ZIP、QA 指标必须真实计算）。

---

## §1 模块定位与范围边界

**一句话定位**（DESIGN.md §12.1）：3DGS / 4DGS 训练**前**的素材生产器——在浏览器里用虚拟相机阵列给 3D 模型拍出可复现的多机位素材（ZIP/MP4），下游直接喂 4DGaussians / EasyVolcap / COLMAP。

**做什么**：模型加载 → 轨迹/机位规划 → 虚拟拍摄（出帧）→ 质检筛选 → 打包导出 → 档案沉淀。
**不做什么**：训练、SfM 重建、渲染评估、真实拍摄数据接入（远期 §18.1 #9）。

**判定规则**（§12.2，加任何新功能前先过这一关）：
1. 是否直接提升「素材能否训练出好模型」？否 → 砍。
2. 是否可复现（同一配置出同一批帧）？否 → 砍。
3. 是否在 `modules/hongyang/orbit-capture/` 内自包含？否 → 改设计。

---

## §2 架构与文件地图

```
src/web-frontend/src/admin/modules/hongyang/orbit-capture/
├── OrbitCapturePage.tsx   页面装配 + 全局状态中枢（59KB）
├── CaptureViewport.tsx    three.js 视口：场景/相机/机位可视化/IR/变换/离屏出帧（77KB，最大最核心）
├── Chrome.tsx             顶栏工具条 + 底栏录制条（图标化，录制灯）
├── Panels.tsx             右侧参数面板（轨迹/层高/仰角/质检展示）
├── RecordModal.tsx        录制设置弹框（3D/4D 页签，布局铁律 §14.7）
├── FramesDrawer.tsx       抽帧抽屉：三页签（帧列表/模型档案/按机位导出）+ 拖拽宽
├── AssetLibrary.tsx       模型档案库三级视图（列表/画廊/详情+一键套用）
├── ModelLibraryPicker.tsx 官方模型库选择器桥接
├── i18n.ts                中英双语字典（中文优先，~37KB）
├── OrbitCapturePage.css   全部样式（52KB）
├── DESIGN.md              设计留档（权威）
├── GUIDE.md               本文档
└── core/                  纯逻辑层（全部可单测）
    ├── types.ts           全模块类型定义
    ├── trajectory.ts      3D 环绕轨迹规划（三档行业预设 §16.2）
    ├── rig.ts             4D dome 机位阵列（分层余数法配额/圈线/IR 信息）
    ├── extractor.ts       出帧管线（时刻外层×机位内层确定性循环 §15.4）
    ├── quality.ts         质检（覆盖/触边/清晰/曝光 → 指标+主因+建议）
    ├── zip.ts             ZIP 契约（合并包/每机位独立包/COLMAP/metadata）
    ├── video.ts           每机位 MP4（WebCodecs）
    ├── motion.ts          程序化动态来源
    ├── gltfAssets.ts      开源骨骼动画资产库（§15.3）
    ├── profiles.ts        模型档案库存储（localStorage 索引 + IndexedDB 海报）
    ├── session.ts         会话持久化（刷新/断网恢复）
    └── download.ts        下载工具
```

**接线点（白名单，仅 3 处）**：`registry.ts` 2 行 + `AdminLayout.tsx` FLUSH_ROUTES 1 行（均带 `[HONGYANG]`）+ `backend/database/migrations/seed_hongyang_orbit_capture.py`（幂等菜单 seed）。

---

## §3 功能清单与实现细节

> 每项标注：入口 → 实现要点 → 验收探针 → 成熟度（★顶尖 / ●达标 / ○待补）。

### 3.1 模型加载与官方模型库桥接 ●
- 入口：左栏图标面板 → 模型选择；**画布拖拽导入**（§28）：模型文件直接拖进中央舞台，悬停虚线浮层提示，drop 复用 `loadByFile` 全链路。
- 要点：桥接官方 ModelLibrary；glTF/GLB/OBJ/STL/SPZ/PLY/SPLT 经 three.js loader 汇入；包围球估计供轨迹/QA/IR 共用。
- 坑：不对称小模型（如 Butterfly）包围球估计偏大 → 默认取景偏远（§16.6 已记录，P0-3 待修）。

### 3.2 3DGS 静态环绕 ●
- 预设：`core/trajectory.ts → TRAJ_PRESETS` 三档（快/标准/精拍），参数对标行业采集区间（§16.1/§16.2 有出处）。
- 自动取景：距离系数 × 包围球半径；`distanceK` 可调。
- 探针：`_probe_qa`（12 断言含 ZIP 链路）。

### 3.3 4D 多机位 dome 阵列 ★（商业顶尖级）
- `core/rig.ts`：层数显式化（`tierCount` 0=自动 / `elevationMaxDeg` 默认 45°）；每层按 cos(仰角) 面积配额、最大余数法守恒总数；2~128 台；仰视环。
- 几何真值位姿 + 虚拟同步零误差 → 与实体棚**等价的数据契约**，且可自由降台数做稀疏视角素材（实体棚做不到，§18.5②）。
- 顶层圈线：72 段几何圆圈（`getRigVizInfo().rings`），3D/4D 统一「层数」口径（§23.3~§23.5）。
- 探针：`_probe_dome` 16 断言。

### 3.4 动态来源（4D 时间轴）●
- 三选一（§15.2）：①骨骼 glTF 动画（含开源资产库 `gltfAssets.ts`）②程序化运动 `motion.ts` ③静态。
- 出帧顺序铁律：**时刻在外层、机位在内层**（§15.4）——保证多机位同一时刻帧严格同步。
- 时间维度闸门（§16.9）：动态时长不足自动拦截报警。
- 数字人支持已实测（§16.8）。

### 3.5 红外感应 · 真实焦距清晰区 ★
- 点击任一机位 → `drawIrFrustum` 按该机位真实视锥+焦距画**清晰深度带**：视轴 × 包围球求交得 [nearD, farD]，亮琥珀=清晰区（锥段+成像框+视线），淡琥珀=失焦段（§24.1/§24.5，非模糊大框）。
- 拾取：Raycaster + pointerdown/up 位移 <6px 判点击（区别于拖拽）。
- 探针：`_probe_ir_capture` 7 断言。

### 3.6 模型变换工具 ●
- 顶栏 TransformMode：`none / rotate / translate / scale`（缩放 §24.5 补），`tc.setMode` 分发；配合镜头远近自动调节。
- 交互与官方编辑器 gizmo 语义一致，但不复用其代码（自包含纪律）。

### 3.7 离屏出帧 · 录制零闪烁 ★（商业顶尖级）
- `CaptureViewport.captureFrame`：`WebGLRenderTarget` + `readRenderTargetPixels` + 独立 2D canvas 翻转合成 Blob——**捕获与可见画布完全解耦**。
- 可见 canvas 全程画观察相机 → 录制期间屏幕零闪烁（根治 §24.2 用户诉求）。
- 代价：SwiftShader 软渲染 ~5.3s/帧（真机 GPU 毫秒级，见 §5 P2-1）。

### 3.8 质检系统 ★
- 指标（§16.4）：画面覆盖面积、触边（edge-cut）、清晰度（blur）、曝光（dark）→ 每帧四维评分。
- `reportSummary().top`：合格率主因诊断（cover-small / cover-large / edge-cut / blur / dark）+ 中文整改建议（拉远相机/缩模型/调光）——不是只给数字，而是给「下一步动作」。
- 已知口径问题：面积覆盖判据对人形/薄片资产天然偏低 → P0-1 待升级（§5）。

### 3.9 导出契约 ●
- ZIP（§15.5/§6.5/§26.5）：合并包 + 每机位独立包两种；内含 `COLMAP images.txt/cameras.txt`、**`transforms.json`（3D）/ `transforms_train.json`（4D，NeRF/nerfstudio/4DGaussians 兼容，camera→world 4x4 + 归一化 time）**、`metadata.json`（位姿真值/fx/fy/时刻/motion_source）、帧 PNG、每机位 MP4。
- 契约稳定：下游 4DGaussians/EasyVolcap 直接可喂。改字段必须同步 §15.5 表格与 `_probe_transforms`。
- 探针：`_probe_qa` 尾段 + `_probe_human`（H5 兼容两种包）+ `_probe_transforms`（15 断言）。

### 3.10 模型档案库 ★
- `core/profiles.ts`：`OcProfile`（整套录制参数快照）localStorage 索引 + IndexedDB posters store。
- 海报：从原图 PNG blob 直采 640px JPEG（高清，点击 antd Image 预览放大）；网格缩略 224px。
- UI：三级视图（列表一行一模型 / 海报画廊 / 参数详情）；KV 行 = 中文主键 + 灰英文键对照 + 值（`ZH_VALS` 枚举翻译，§24.6）；详情「一键套用」回填全部参数。
- **优质标签**（§31.3）：`starred/starredAt` + `sortProfiles` 标星置顶；重采集不丢标（upsert 继承 prev.starred）——这是 Auto-Pilot「按历史最佳参数自动填」的数据来源。
- **一键套用 = 模型+参数一体**（§31.4）：modelKey 不一致且档案有 url → 连模型一起加载（复用 loadFromLibrary）+ 自动 fitCamera。
- 探针：`_probe_assets_ui` 5 断言 + `_probe_fix5` S1~S3。

### 3.11 会话持久化 ●
- `core/session.ts`：刷新/断网后恢复模型选择与参数（类型判定修复见 §21）。
- 探针：`_probe_session` 10 断言。

### 3.12 视觉语义系统 ●（用户终审级铁律，§13）
- 黄=采集/机位语义，蓝=观察/交互语义，**绝不混色**；IR 感应用琥珀橙。
- 录制灯：只在相机尾部长方形闪红灯（§22.1）；底栏全面图标化，开拍按钮 `.oc-bb-start` 用 `is-recording` class 判态。
- 第三人称视角：观察相机看「相机阵列拍模型」（★ 核心视觉规则 §13.3）。

### 3.13 统一异常上报 ★（DESIGN.md §27）
- **官方底座**：`@/core/errors/errorReporter`（全局 error/unhandledrejection 采集）→ `POST /api/v1/system/errors/report` → 后端指纹聚合入库 → 总控台巡检面板可见。**零官方文件改动，只 import。**
- **模块接入层**：`core/diagnostics.ts`——`ocFail`（真故障：加载失败/采集中断/打包失败）与 `ocSoft`（预期降级：缓存满/海报压缩失败/恢复走兜底），component 统一 `orbit-capture/<域>`（model-load/capture/package/session/profiles/viewport/picker），message 带 `[OC·域]` 前缀。
- **纪律**：新增任何 try/catch 必须二选一接 `ocFail`/`ocSoft`，**禁止新增静默吞错**（dispose/cleanup 类真无害除外）。
- 探针：`_probe_diag` 6 断言（真实触发失败 → 拦截上报请求 → 断言 payload）。

### 3.14 显示设置面板 ★（DESIGN.md §29/§30）
- `core/vizSettings.ts`：markerScale（默认 **2×**）/pointSize（默认 **0.12**）/**lineWidth（默认 2px）**/blinkOn/colorIdle/colorDone/colorIr，localStorage `oc.viz.v1` 持久化。
- UI：左栏第 5 个「显示」页签 → DisplayPanel；**布局铁律（§30.3）：标签居左控件居右每项一行不跨行**（`.oc-disp-row`）；改动即时生效 + 持久化。
- 视口全参数化：`setVizSettings()` 注入 → makeRigMarker/makeCaptureRig/showTrajectoryViz/showRigFrustum 取值绘制；录制尾灯红色语义固定不改色。
- **环绕线粗细（§30.2）**：WebGL LineBasic 恒 1px，真粗线走 Line2/LineMaterial（`buildVizLine` 统一入口，≤1.3px 退回 LineBasic）；Line2 材质必须登记 `vizLineMatsRef` 并在 **ResizeObserver 同步 `mat.resolution`**、重建可视化时清空。
- **Effect 顺序铁律**：`setVizSettings` 注入 effect 必须声明在可视化重建 effect **之前**（否则重建读到旧设置——探针 V3 实测抓过）。
- **动态模型播放铁律（§30.1）**：3D「静止」只在开拍瞬间（`startCapture` 显式 static，finally 恢复）；**保存 3D 参数绝不冻结画布动画**。
- 探针：`_probe_vizset` 6 断言 + `_probe_vizline` 6 断言（线宽/紧凑布局/动态模型不冻结）。

---

## §4 成熟度评级：哪些已达商业顶尖级

**对标对象**：4dv.ai（4D 实体棚）、Polycam/Luma 桌面采集、SuperSplat/PlayCanvas。

| 能力 | 级别 | 达标理由 |
|:--|:--|:--|
| 4D dome 虚拟阵列（分层配额/真值位姿/零同步/自由降台） | ★ 顶尖 | 实体棚数百万投入给的数据契约，这里零设备等价给出，且稀疏视角可任意降台（实体棚做不到）|
| 离屏出帧零闪烁 | ★ 顶尖 | 捕获与显示解耦的架构在同类 Web 采集工具中少见；录制期间 UI 完全流畅 |
| 红外感应真实焦距清晰区 | ★ 顶尖 | 视锥×包围球求交的「清晰/失焦」分段可视化，属自研首创交互 |
| 质检主因诊断 | ★ 顶尖 | 不止给指标，还给主因+可执行整改建议 |
| 模型档案库（海报高清/中英对照/一键套用） | ★ 顶尖 | 中文优先 KV 对照 + 640px 海报直采，产品化程度高 |
| 3D 环绕三档预设（参数有出处） | ● 达标 | 行业区间对齐，但取景判据待人形专用升级 |
| 导出契约（COLMAP/metadata/视频） | ● 达标 | 字段完整可喂下游；缺深度/mask 与流式大容量导出 |
| 动态来源 | ● 达标 | 骨骼+程序化覆盖主流；缺物理模拟与多 clip 拼接 |
| 灯光 | ● 达标（2026-11-16 纠偏） | **三点布光已落地**：ambient/key/rim 三灯（CaptureViewport.tsx:716 rim 真实光源）+ 三档预设（Panels.tsx:371，`light.three` 0.5/1.4/1.2）+ 档案持久化；HDR 环境贴图**暂缓**——下游 4DGaussians/EasyVolcap 官方契约不消费 HDR，单套素材内光照必须恒定（§36 反审查）|
| 取景判据 | ● 达标（2026-11-16 纠偏） | **人形判据已落地**：`quality.ts:198` 的 `tallAsset` 豁免（heightFill≥0.6 且 bboxH/bboxW>2 时不按面积误杀）+ `autoFrameStep`（extractor.ts:98）；GUIDE 旧版标「待补」属文档漂移（§36 反审查）|
| 大规模帧管理 | ○ 待补 | 全驻内存，万帧级会爆（§18.1 #6）|

---

## §5 改善提升 Backlog（现有核心功能上，按优先级）

> **⚠️ 2026-11-16 优先级重构（用户定调「先有→再好→再优→再顶尖」）**：本表已按 DESIGN.md **§25 行业分诊**重构——参数自动化（Auto-Pilot）升为最高优先，原 P0 三项**并入 V1/V2**，原 P1 回放器/深度/流式**降级 V3**。下面保留原表供对照。

### §5.0 当前最高优先：Auto-Pilot 智能参数自动化（DESIGN.md §25 设计稿，集成待用户确认）

- **用户路径收敛为 3 步**：选模型 → [3D/4D] → 开拍；20+ 人工参数按模型形状自动填充（AssetProfile 体检 + 参数矩阵 + 试拍自校 ≤2 轮），全部可覆写。
- **V1.5 下游实证**（DESIGN.md §26 排序第 1）：transforms.json 补齐 + 4DGaussians 真训练一次验证 ZIP（行业惯例：素材必须下游验证才算交付）。
- **V1 先有**：体检/矩阵/自校/双模式/人形 QA 判据 → 验收 Butterfly 零参数开拍合格率 ≥90%。
- **V2 再好**：自动三点布光（已落地）+ 自动置地居中。~~独立 masks/ 目录~~ **已砍**（§36 反审查：下游 4DGaussians/EasyVolcap 官方契约不消费；透明 PNG 的 alpha 通道已覆盖同等功能且零成本；4DGaussians 对 RGBA 白背景还有训练崩塌警告——费力不讨好）。
- **V3 再优**：回放器/深度图开关/流式写盘。**V4 顶尖**：舞台自动化 + Agent 命令总线。
- **⛔ V1/V2 不新增**：球面覆盖热力图（不直接提升素材、仅可视化，等 Auto-Pilot 内化再议）· dHash 近重复帧（虚拟相机角度精确，无连拍冗余，场景错配）· 曝光三段质检（虚拟渲染曝光确定，行业七项针对手机漂移）。逐项证据见 §36。
- 防鸡肋三问（并入 §12.2 判定）：顶尖团队真用？不做损失什么？小白零学习成本？

| # | 级别 | 项目 | 现状 → 动作 → 验收 |
|:--|:--|:--|:--|
| P0-1 | ✅ 已完成 | **取景判据人形专用** | 已落地：`quality.ts:198` tallAsset 豁免（heightFill≥0.6 + bboxH/bboxW>2）+ `autoFrameStep` 自动距离校正；原表「待补」为文档漂移，§36 已纠偏。剩余：Butterfly 实测合格率验收（需真机/探针） |
| P0-2 | ✅ 已完成（HDR 暂缓） | **灯光扩展** | 三点布光已落地（rim 真实光源 + 预设 + 持久化）；**HDR 环境贴图经 §36 反审查判定暂缓**——下游 4DGaussians/EasyVolcap 官方数据契约不消费 HDR，且单套素材内光照必须恒定，加了是费力不讨好 |
| P0-3 | 高 | **默认预设取景自检** | 不对称小模型默认取景偏远（实测覆盖 6~37%）→ 加载后按包围盒非对称轴微调 distanceK，或首帧 QA 不达标自动提示一键修正 → 默认预设首帧覆盖 ≥30% |
| P1-1 | 中 | **多机位同步回放器** | 采集后无法逐机位预览「这台相机拍了什么」→ 抽屉加 replay 页签（按时刻×机位网格回放已出帧）→ 4dv.ai 式 replay 最小可用 |
| P1-2 | 低（§36 降级） | **深度图输出（mask 已砍）** | 深度：V3 开关默认关，待 V1.5 下游实证决定；**mask 独立输出已砍**——透明 PNG 的 alpha 已提供同等信息（has_alpha_mask 已随 ZIP），4DGaussians 官方契约不需 masks/ 目录，行业「刚需」结论针对实体采集遮挡剔除，与本模块虚拟纯色背景场景错配 |
| P1-3 | 中 | **内存优化** | 帧全驻内存 → 流式写盘（File System Access API）或分批打包 → 万帧级采集不崩 |
| P2-1 | 中 | **真机 GPU 分辨率** | SwiftShader 软渲染 5.3s/帧 → 真机 GPU 验证 4K，8K 走分块出帧 → 4K 单帧毫秒级 |
| P2-2 | 低 | **舞台模式前置件** | 单模型单来源 → 多物体同台 + 阵列半径 10~50m 手动设定（P2 阶段第一步）|
| P2-3 | 低 | **Agent 工具注册** | 手动配置 → 注册进 web3D 命令总线（L1），自然语言「给这个舞台配 24 台机位」（§18.5⑥，两大模块会师）|

---

## §6 未来方向（路线图，承接 DESIGN.md §18.3 + §18.5 行动项）

| 阶段 | 内容 | 交付判据 |
|:--|:--|:--|
| **P1 素材质量补强**（即本文档 §5 的 P0+P1） | 取景判据/灯光/clip 拼接 | X Bot 素材合格率 ≥90% |
| **P2 舞台模式** | 场景级多物体/大空间阵列、流式导出（WebCodecs 直出 MP4 不落 PNG）、断点续拍+任务队列、**多数字人同台**、**稀疏视角模式（只启用 4/6/8 台）** | 8 台×10s 舞台素材一键过夜产出 |
| **P3 高保真** | 4K/8K 真机 GPU、深度+mask、影视级三点布光/阴影 | 8K 单帧出图、深度图随 ZIP |
| **P4 生态桥** | Blender/UE 轨迹复刻脚本、真实拍摄位姿接入、4DGS 实时回放器、**4DGS 紧凑导出（TB→100MB 级）**、投影/元宇宙直播管线 | Blender 同轨迹出帧一致性校验 |

**商业定位锚点**（§18.4/§18.5，评审已验证）：①虚拟棚替代实体棚数据生产；②实体棚采购前虚拟预演机位（几百万决策的廉价保险）；③A2O LITE《NEON》用 4DV.ai 公开演出 = 「虚拟舞台 4D 摄影」有真实付费方的商业实证；④市场边界警示：别 all-in 娱乐，4D 素材第二身份是「动作轨迹数据源」（喂具身智能/机器人学习）。

---

## §7 测试探针手册

**位置**：`D:\APP-WEB\web3D\.workbuddy\tmp-probe\orbit-two-state\_probe_*.mjs`（Playwright + SwiftShader，跑前端 dev server）。

| 探针 | 断言 | 覆盖 |
|:--|:--|:--|
| `_probe_ir_capture` | 7 | IR 感应清晰区/拾取/视锥分段 |
| `_probe_dome` | 16 | 4D 分层/圈线/配额守恒/顶层圈 |
| `_probe_drawer` | 7 | 抽屉三页签/拖拽宽/空态 |
| `_probe_assets_ui` | 5 | 档案库列表/画廊/详情/套用 |
| `_probe_session` | 10 | 会话持久化/恢复 |
| `_probe_light` | 5 | 灯光/曝光 |
| `_probe_stylemap` | 4 | 视觉语义（黄蓝二分等） |
| `_probe_preview4d` | 5 | 4D 预览语义 |
| `_probe_ui_tidy` | 9 | UI 收纳/图标化/录制灯 |
| `_probe_transforms` | 15 | transforms.json（3D）/transforms_train.json（4D）NeRF 契约（camera_angle_x/正交/c2w/file_path/time） |
| `_probe_diag` | 6 | 统一异常平台接入：真实触发模型加载失败 → 拦截 POST /api/v1/system/errors/report → payload 带 component=orbit-capture/model-load + 上报后页面不崩 |
| `_probe_drop` | 5 | 画布拖拽导入：悬停浮层/移出消失/drop 走 loadByFile/失败经统一上报/页面不崩 |
| `_probe_vizset` | 6 | 显示设置面板：标记大小 6×/改色真实重绘/持久化/恢复默认/不崩 |
| `_probe_vizline` | 6 | 线宽调控（Line2 fatLines>0）+ 紧凑布局（单行 7 项）+ 保存 3D 参数动态模型不冻结 |
| `_probe_fix5` | 6 | 模型消失自愈（全程 hasModel）+ 红外 irIdx 一一对应/空白清除 + 优质标签落库/置顶 + 套用连模型加载 |
| `_probe_shiftscale` | 6 | 缩放 Shift 等比例约束：无 Shift 自由 / Shift X→[2,2,2] / Shift Y→[1.5,1.5,1.5] / 松开恢复 / 零报错 |
| `_probe_way3` | 7 | 环绕方式三选一（§35）：三按钮/旧预设与分布方式消失/底栏三图标同源/平面 36·多层 80·全包裹 138/全包裹隐藏俯仰范围/4D 两按钮 toast 环形半球/取景框无暗遮罩 |
| `_probe_qafix_core` | 7 | §37 core 真 bug：帧数预览=实际出帧/俯仰·方位无越界分箱/人形判据单一真源不矛盾（esbuild 内存 bundle 纯函数，node 直跑，无需浏览器）|
| `_probe_qafix_ui` | 6 | §37 UI 真 bug：录制中档案套用被守卫拦截(方式不变+locked 提示)/停止后套用正常生效/页面无新错误 |
| **合计** | **132** | 全绿 = 基线达标 |

辅助/废弃：`_probe_qa`（12 断言，80 帧全链路 ZIP，跑一次 ~10 分钟）、`_probe_human`（H5 兼容断言）、`_probe_rignote`（**已废弃**——断言的功能被用户要求移除）、`_probe_capicon`/`_probe_trajui`（**已淘汰**——§35 三选一重构后其断言全部被 `_probe_way3` 覆盖，防重复纪律）。

**运行环境坑（必读，防重踩）**：
1. SwiftShader ~5.3s/帧 → 80 帧全链路 ≈570s，**必须 `run_in_background` + TaskOutput 轮询**（600s 命令上限会掐死前台探针）。
2. 沙箱跨轮杀后台进程 → 服务/探针必须在**同一轮内**「启动 + 验证 + 跑完」。
3. 底栏按钮已图标化无 `textContent` → 用 class 判态：`.oc-bb-start` 的 `is-recording`（两阶段判定，轮询上限 650 次）；ZIP 导出点 `.oc-frames-rail` 首个 button。
4. `.oc-lib-item` 隐藏实例 → 需 `visible=true` + 先展开左栏面板（`.oc-leftrail .oc-iconbtn[0]`）才可点击。
5. QA 口径断言写法：`(frames % 20 === 0 && frames >= 20) && cams >= 1`——兼容合并包与每机位独立包两种产物。
6. PowerShell `Select-String -Context` 行号易误导 → 改带行号打印核对后再手术。
7. **Raycaster 阈值坑**：`params.Line.threshold` 默认 1 世界单位——机位标记的 LineSegments 会变成 1 单位粗的「可点管」，点上层命中下层（红外错位根因）。标记线框必须 `raycast=()=>{}` 禁用，拾取只靠 Mesh + 隐形球，阈值钳 0.001。
8. **spark 失败必须可自愈**：禁止把 spark 失败做成永久闩锁（普通 renderer 画不出 splat → 模型隐身）。口径 = 连续 8 帧失败才降级 + 降级期每 2s 重试 + loadModel 重置（§31.1）。
9. **面板 Segmented 断言用「存在」不用「第一个」**：spherical 态轨迹面板有 3 个选中项（模式/分布/方位），`querySelector` 首个不一定是模式项（§32.3）。
10. **antd message 存留 ~3s**：连续动作读 toast 必须取**最后一条**匹配（`filter().pop()`），否则读到上一动作的 toast。

---

## §8 开发与提交纪律（外部开发者规范 v2.0，见 DESIGN.md §19）

1. **分支**：`dev-<功能名>` 从官方最新 `dev` 切出，小步 `rebase origin/dev`；推完**必须开 PR 到 dev**（模板：功能/接线点/依赖/数据库/自测/已知问题）。
2. **代码**：全部自包含在 `modules/hongyang/orbit-capture/`；系统文件只碰白名单三处且带 `[HONGYANG]`；提交信息 `feat(<模块>): <一句话> [HONGYANG]`；**docs 与 feat 分开提交**。
3. **提交前自查**：`tsc -b` 零错 + `npm run build` 通过 + `git diff --stat` 确认无越界文件 + `git grep` 确认无密钥/令牌/业务数据入库。
4. **禁区**：`.db`/日志/探针/业务数据/任何密钥绝不入库；`.workbuddy/` 不入库；令牌类凭据只存在于会话，不写任何文件。

---

## §9 已知坑 / 历史 Bug 清单（防再踩）

| 坑 | 现象 | 对策 |
|:--|:--|:--|
| Butterfly 默认取景偏远 | 覆盖 6~37%、54 帧触边、合格率 31% | 包围球估计对不对称小模型偏大 → P0-3 修复；QA 按设计正确报警属正常行为 |
| 面积覆盖判据 | 人形/薄片合格率误报 | P0-1 高度填充率判据 |
| 隐藏实例点击 | `.oc-lib-item` display:none 时不触发加载 | 探针里先展开面板 + visible=true |
| 图标化按钮轮询 | textContent 为空导致轮询立即退出 | 改 class 判态（§7 坑 3） |
| 4D 顶层无圈（历史） | dome 顶层圈线缺失 | §23.4 已修，`_probe_dome` 回归守护 |
| 录制闪烁（历史） | 拍照白屏遮挡 | §24.2 离屏出帧根治 |
| LABELS 键重复 | 档案详情字段文案冲突 | 合并中性文案；新增档案字段时先查 `AssetLibrary.tsx LABELS` 去重 |
| SwiftShader 性能 | 80 帧 ~2 分钟 | 后台运行 + TaskOutput（§7 坑 1） |
| 出帧异常致场景损坏（§37 已修） | captureFrame 中途抛错 → 辅助元素永久隐藏/黑屏 | 幂等 restoreScene + try/finally 兜底 |
| 录制中档案套用（§37 已修） | 全模块唯一漏守卫的写入口 → 半套用假成功 | applyProfile 加 recording 守卫 |
| 预览链泄漏（§37 已修） | 重复调用多链并行 + 卸载后永久循环 | timer 句柄 + 单飞 + 卸载清理 |
| 帧数预览漂移（§37 已修） | 水平模式俯仰非对称时 UI 帧数≠出帧 | estimateFrameCount 用同一俯仰中值 |
| 人形判据矛盾（§37 已修） | 自校说合格、质检说不合格 | 抽 isTallAsset() 单一真源 |

---

## §10 快速上手 Checklist

- [ ] 读 DESIGN.md §12（边界）+ §13（视觉语义）+ §15.5（ZIP 契约）
- [ ] 读本文档 §2 文件地图 + §3 功能细节
- [ ] 启动前端 dev server，人工过一遍：加载模型 → 3D 采集 → 4D 采集 → IR 点击 → 抽屉 → 档案库 → ZIP 导出
- [ ] 跑活跃探针确认 132 断言全绿（§7 表）
- [ ] 新功能先过 §1 判定规则 → 设计写进 DESIGN.md 新小节 → 编码 → 写探针实测 → `tsc -b` + `npm run build` → feat/docs 分离提交 → PR
- [ ] 改 ZIP 契约字段时同步 §15.5 表格与 `_probe_qa` 断言
