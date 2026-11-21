# 环绕录制抽帧模块 · 核心维护与开发指南（GUIDE）

> **本文档目的**：给下一个接手维护/开发的 Agent 或工程师一份「一张地图」——模块是什么、每个功能怎么实现、哪些已达商业顶尖级、还差什么、下一步做什么、怎么验收、怎么提交。
> **配套权威文档**：`DESIGN.md`（§0~§40 全程设计留档，按时间序；含 §32~§35 交互重构 / §36 行业反审查 / §37 QA 真 bug / §38 画质提升 / §39 像素级验证与达标审查 / §40 模型中心四页签）。本文档是横切视角的导航与路线图，细节出处一律指向 DESIGN.md 对应章节。4DGS 训练素材标准见 `TRAINING-DATA-SPEC.md`（T2/T1/T0/reject 与训练等级门禁）。
> **🎯 找界面控件在哪 / 某个按钮干什么 / 状态源在哪 → 直接看 §3.15「界面分区详解」（接手开发必读）**。
> **最后更新**：2026-11-16 傍晚 · §37 全模块 QA 代码审查与真 bug 修复后状态（提交号见 dev-one 最新；权威细节在 DESIGN.md §36/§37）。

---

## §0 30 秒上手（新 Agent 必读）

1. **先读边界**：DESIGN.md **§12**（范围边界：只做「训练前素材生产」，不做训练/SfM/评估）+ **§13**（视觉语义铁律：黄/蓝二色、第三人称视角、开拍入口唯一）。任何新功能先过 §12.2 判定规则，不通过就不做。
2. **再读地图**：本文档 §2（文件地图）+ §3（功能清单）。
3. **跑基线**：按 §7 跑活跃探针确认全绿（当前 **310 断言**，按 §7 表分项求和；含 §37~§60 新增探针），再动手改代码。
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
├── OrbitCapturePage.tsx   页面装配 + 全局状态中枢（65.6KB）★ 所有状态/守卫/接线在这
├── CaptureViewport.tsx    three.js 视口：场景/相机/可视化/IR/变换/离屏出帧（89.4KB，最大最核心）
├── Chrome.tsx             顶栏工具条 + 底栏录制条（图标化；底栏环绕方式三图标 §35）
├── Panels.tsx             右栏参数面板（轨迹三方式/层高/俯仰/灯光/质检展示/显示设置）
├── RecordModal.tsx        录制设置弹框（3D/4D 页签，布局铁律 §14.7）
├── FramesDrawer.tsx       抽帧抽屉：三页签（帧列表/模型档案/按机位导出）+ 拖拽宽
├── AssetLibrary.tsx       模型档案库三级视图（列表/画廊/详情+一键套用/标星）
├── ModelLibraryPicker.tsx 官方模型库选择器桥接
├── ModelHubModal.tsx       ★ §40 模型中心四页签弹窗（上传/库/批量链接/工作区）
├── i18n.ts                中英双语字典（中文优先，37.1KB）
├── OrbitCapturePage.css   全部样式（49.8KB）
├── DESIGN.md              设计留档（权威，§0~§38）
├── GUIDE.md               本文档（§3.15 界面分区详解 = 接手必读）
└── core/                  纯逻辑层（全部可单测）
    ├── types.ts           全模块类型定义（4.0KB）
    ├── trajectory.ts      3D 环绕规划：TRAJ_WAYS 三方式/wayOfTraj/applyWay（§35，13.0KB）
    ├── rig.ts             4D dome 阵列：分层余数法配额/圈线/wayFromLayout（14.7KB）
    ├── extractor.ts       出帧管线（时刻外层×机位内层确定性循环 §15.4；16.7KB）
    ├── quality.ts         质检（覆盖/触边/清晰/亮度 + 主因 + isTallAsset 单一真源；17.9KB）
    ├── zip.ts             ZIP 契约（合并包/每机位独立包/COLMAP/metadata；34.7KB）
    ├── video.ts           每机位 MP4（WebCodecs；7.3KB）
    ├── motion.ts          程序化动态来源（5.0KB）
    ├── gltfAssets.ts      开源骨骼动画资产库（§15.3；6.0KB）
    ├── profiles.ts        档案库存储（localStorage 索引 + IndexedDB 海报；12.0KB）
    ├── session.ts         会话持久化（刷新/断网恢复；5.4KB）
    ├── vizSettings.ts     显示设置（标记大小/点径/线宽/三色；3.5KB）
    ├── diagnostics.ts     统一异常上报（ocFail/ocSoft；2.7KB）
    └── download.ts        下载工具（0.5KB）
```

**接线点（白名单，仅 3 处）**：`registry.ts` 2 行 + `AdminLayout.tsx` FLUSH_ROUTES 1 行（均带 `[HONGYANG]`）+ `backend/database/migrations/seed_hongyang_orbit_capture.py`（幂等菜单 seed）。

---

## §3 功能清单与实现细节

> 每项标注：入口 → 实现要点 → 验收探针 → 成熟度（★顶尖 / ●达标 / ○待补）。

### 3.1 模型加载与官方模型库桥接 ●
- **★ 统一入口：模型中心（§40）**——model 面板顶部「打开模型中心」按钮，四页签：上传（拖拽+浏览）/ 模型库（官方库网格+Add）/ 批量链接（多行 URL 串行导入）/ 工作区（本地档案一键套用）。"先有模型"一处搞定。格式标注按视口真实能力（GLB/GLTF/OBJ/PLY/SPZ/SPLAT，不标 FBX/STL/USDZ）。
- 次级入口：左栏 model 面板内三页签（库/动态/手动）；**画布拖拽导入**（§28）：模型文件直接拖进中央舞台，悬停虚线浮层提示，drop 复用 `loadByFile` 全链路。
- **并发安全（§44）**：`loadModel` 带加载令牌，快速连续换模型时过期请求自动丢弃，不会多个模型重叠；`getModelCount()` 诊断句柄可断言场景里模型数（正常 0/1）。
- 要点：桥接官方 ModelLibrary；glTF/GLB/OBJ/STL/SPZ/PLY/SPLT 经 three.js loader 汇入；包围球估计供轨迹/QA/IR 共用。
- 已知问题：不对称小模型（如 Butterfly）包围球估计偏大 → 默认取景偏远（§16.6 实测覆盖 6~37%）。属 §5 backlog 的 P0-3/Auto-Pilot 取景自校范畴，尚未收口；QA 按设计报警属正常行为。

### 3.2 3DGS 静态环绕 · 方式三选一 ●（§35 重构）
- **三种环绕方式（唯一选择口径）**：`平面环绕`（单圈 36 帧·快）/ `多层环绕`（±45° 四层 80 帧·行业标配）/ `全包裹`（±75° 六层 138 帧·含顶部）。用户定调的**意图词命名**，取代旧「预设/采集方式/分布方式」三层控件。
- 单一真源：`core/trajectory.ts → TRAJ_WAYS`（三方式 patch 参数）+ `wayOfTraj(cfg)` 判定（俯仰 ±70° 以上归全包裹）+ `applyWay(cfg, key)` 切换。**旧 `TRAJ_PRESETS/matchPreset/capModeFromTraj/SimpleCapMode` 已全部删除**——不要再引用。
- 字段按方式显隐：平面仅每圈采样；多层含层数/带距/俯仰；全包裹隐藏俯仰范围（固定 ±75° 保证顶部有覆盖）。参数对标行业采集区间（§16.1/§16.2 有出处）。
- 自动取景：距离系数（radiusScale）× 包围球半径；§37 已修面板帧数预览与实际出帧同源。
- 探针：`_probe_way3` 7 断言（三按钮/36·80·138 帧/全包裹隐藏俯仰）+ `_probe_qa`（12 断言含 ZIP 链路）。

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
- **Shift 锁等比（§34）**：缩放时按住 Shift → 三轴等比不变形（PS/Figma 通行惯例）；实现在 CaptureViewport mount effect 的 `mouseDown/objectChange/mouseUp` 状态机；`window.__ocTc` 调试句柄供探针用。
- 交互与官方编辑器 gizmo 语义一致，但不复用其代码（自包含纪律）。
- §37 已修：换模型先 `tc.detach()` 再按当前模式重 attach（否则幽灵手柄）。
- 探针：`_probe_shiftscale` 6 断言。

### 3.7 离屏出帧 · 录制零闪烁 ★（商业顶尖级）
- `CaptureViewport.captureFrame`：`WebGLRenderTarget` + `readRenderTargetPixels` + 独立 2D canvas 翻转合成 Blob——**捕获与可见画布完全解耦**。
- 可见 canvas 全程画观察相机 → 录制期间屏幕零闪烁（根治 §24.2 用户诉求）。
- **画质（§38/§63）**：≤2.5MP 出帧走 **真 SSAA 2×**（sRGB→线性光 2×2 平均→sRGB，透明图预乘 alpha）；>2.5MP 保留 MSAA 4×。默认 **1080p 无损 PNG**，三档 SD720/HD1080/4K2160。**红线：任何自动化只提画质不降画质**。1080p SSAA 在 SwiftShader 实测 6.4s/帧（真机 GPU 毫秒级）。
- 代价：SwiftShader 软渲染 ~5.3s/帧（真机 GPU 毫秒级，见 §5 P2-1）。
- 探针：`_probe_quality` 7 断言（默认1080p/三档/MSAA maxSamples=4/PNG无损/无错误）。

### 3.8 质检系统 ★
- 指标（§16.4）：画面覆盖面积、触边（edge-cut）、清晰度（blur）、曝光（dark）→ 每帧四维评分。
- `reportSummary().top`：合格率主因诊断（cover-small / cover-large / edge-cut / blur / dark）+ 中文整改建议（拉远相机/缩模型/调光）——不是只给数字，而是给「下一步动作」。
- **人形判据已落地（§36 纠偏，原「待升级」已过时）**：`isTallAsset()`（bboxH/bboxW>2 且高度填充≥0.6）为**单一真源**，`frameVerdict` 与 `autoFrameStep` 共用——高瘦资产按高度填充而非面积判定，不误杀。4D 另有时间维度指纹校验（`temporal.staticScene`，抓「每个时刻同一张图」）。
- **模糊门改为灾难性门 5（§63）**：虚拟渲染无失焦/运动模糊；实测清晰帧最低 14.3、2px 模糊最高 2.8，取 5 分界。旧 30 会误杀平滑 Penguin(14.3) 与 XBot(23.8)；`sharpVar` 只诊断不判废。
- 报告随 ZIP 以 `quality_report.json` 输出（§36 已修 metadata/README 曾虚假声明"未实现"的问题）。
- **自修复闭环（§48）**：数字真实（真实渲染帧的 Laplacian/触边/前景像素分析，非造假）；录制自校 factor 不再只弹 toast——默认**自动回写**取景参数（3D radiusScale / 4D radiusOverride），关自动时提供**一键修复**按钮；经验存档案 `snapshot.autoFixed`，一键套用时带出，下次同类模型不再重犯。开关在轨迹面板「智能自修复取景」（默认开，localStorage 记忆）。

### 3.9 导出契约 ●
- ZIP（§15.5/§6.5/§26.5）：合并包 + 每机位独立包两种；内含 `COLMAP images.txt/cameras.txt`、**`transforms.json`（3D）/ `transforms_train.json`（4D，NeRF/nerfstudio/4DGaussians 兼容，camera→world 4x4 + 归一化 time；`camera_angle_x`=水平 FOV、`camera_angle_y`=垂直 FOV、`fl_x/fl_y/cx/cy`）**、`metadata.json`（位姿真值/fx/fy/时刻/motion_source）、帧 PNG、每机位 MP4。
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
- **底栏环绕方式三图标（§35）**：环形（平面）/ 叠层（多层）/ 地球（全包裹），`.oc-cap-icon.is-active` 蓝态；4D 只显两图标。与右栏三按钮同真源。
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
- **训练/展示双模式灯光（§50/§52）**：画质面板顶部开关（默认开=训练）——训练模式：金属去镜面+均匀柔光+光位角度/强度可调（颜色视角稳定，3DGS 训练最稳）；关闭=展示模式：对标官方 dx.gl 灯光工具（ACES 色调 + 环境反射 env% + gloss + 地面 None/Shadow/Reflect），仅浏览用。**录制前强制切回训练灯光**（展示高光会毁训练）。4D 几何参数（布局/机位数/俯仰/层数/半径）已可右侧轨迹面板实时调控（§52），时间维度仍在弹框。

---

### 3.15 界面分区详解 ★（接手开发必读 · 控件→文件→状态源对照）

> 本节回答三个问题：**某控件在哪个文件渲染 / 它读写哪个状态源 / 改动时要同步哪里**。所有状态中枢在 `OrbitCapturePage.tsx`，所有渲染句柄在 `CaptureViewport.tsx`（通过 `viewportRef.current?.xxx()` 命令式调用）。

**整体布局**（`OrbitCapturePage.tsx` 装配，样式全在 `OrbitCapturePage.css`）：
```
┌─────────────────────────────────────────────────────┐
│ TopCapsule 顶栏胶囊（Chrome.tsx）                     │
│  [16:9|1:1|9:16] │ 取景 网格 自转 红外 全屏           │
├──────┬──────────────────────────────┬───────────────┤
│Left  │  CaptureViewport 中央 3D 视口 │ RightPanel    │
│Rail  │  (CaptureViewport.tsx)        │ (Panels.tsx)  │
│5图标 │  canvas + 取景框浮层            │ 随 left tab   │
│(模型/│  + 拖拽导入浮层                 │ 切换内容      │
│轨迹/ │                               │               │
│质检/ │                               │               │
│输出/ │                               │               │
│显示) │                               │               │
├──────┴──────────────────────────────┴───────────────┤
│ BottomBar 底栏（Chrome.tsx）                          │
│  ●开拍 │⚙设置 │▶预览 │[平面|多层|全包裹]│暂停│≡列表    │
└─────────────────────────────────────────────────────┘
   + RecordModal 录制设置弹框 / FramesDrawer 右侧抽帧抽屉（覆盖层）
```

**① 左栏 LeftRail**（`.oc-leftrail`，`Chrome.tsx:39-57`）
- 5 个图标按钮 `TabKey = model | trajectory | quality | output | display`，决定右栏显示哪个面板。
- 状态源：`OrbitCapturePage` 的 `tab` state。**录制中 `locked` 禁用**（`LeftRail locked` prop）。

**② 顶栏 TopCapsule**（`.oc-topcap`，`Chrome.tsx:59-134`）
- 画幅三胶囊 `16:9/1:1/9:16`（`.oc-cap-pill`）→ `onAspect` → 页面 `changeAspect`（**双写** options + recSettingsRef，§33 画幅漂移修复）。
- 图标按钮（均 `.oc-cap-icon`）：取景 `onFit` / 网格 `onGrid` / 自转 `onSpinToggle` / 红外 `onIrToggle` / 全屏 `onFullscreen`。
- 红外开关 → `irOn`，开启后点画布机位高亮视锥（见 3.5）；录制中锁定。

**③ 中央视口 CaptureViewport**（`CaptureViewport.tsx`，命令式句柄）
- 可见 canvas 全程画**观察相机**（第三人称）；离屏 RT 出帧（3.7）。
- 句柄方法（`viewportRef.current`）：`loadModel / setGridVisible / fitCamera / showTrajectoryViz / showRigViz / setIrMode / captureFrame / setTransformMode / setSuspended / setInteractive / setMotion / seekMotion / playPreview / stopPreview / getViewState / getRigVizInfo / getLighting / hasModel / getBounds / projectTrajectory` 等。
- 调试句柄（探针用）：`window.__ocViewport`（页面装配）、`window.__ocTc`（变换手柄，§34）。
- 画布拖拽导入（§28）：drop → `loadByFile`。

**④ 右栏面板 Panels**（`Panels.tsx`，按左栏 tab 切换）
- model：顶部「打开模型中心」按钮（§40 四页签弹窗：上传/库/批量链接/工作区）。**首次进入且无模型时弹窗自动弹出**（半透明毛玻璃、宽 660，用户关过一次后本次会话不再弹；有缓存模型恢复则不打扰）；下方现有三页签（库/动态/手动）+ **模型变换 2×2 网格**（旋转/移动/缩放/复位，§3.6；单行会横向溢出，已修）。**动态模型**：2 列紧凑网格（约 137×38），每卡带类型徽标（人形/骨骼/形变/节点/道具）。
- trajectory：**环绕方式三按钮**（平面/多层/全包裹，`TRAJ_WAYS`）+ 按方式显隐的参数；3D 用 `applyWay`，4D 用 `setRigLayoutStyle`。**§62 布局**：推荐卡（压缩）→ 三方式 → 角度覆盖（默认折叠成摘要）→ 参数细节（3D 默认折叠、4D 阵列参数默认展开）→ 帧数 sticky footer；不再出现整面板滚动（1600×900 实测 424/424）。**§63 自动填**：4D 激活时立即按推荐填机位/层/时刻（锁定字段除外，卡带「已自动填充/手动」）；新模型自动补 1080p/PNG/黑底/训练灯光（未锁字段）。
- quality：灯光三档预设（默认/明亮/三点布光，ambient/key/rim）+ 质检摘要展示。
- output：导出设置 + ZIP/MP4 下载入口。
- display：显示设置面板（§3.14）。

**⑤ 底栏 BottomBar**（`Chrome.tsx:136+`，`.oc-bottombar`）
- **唯一开拍入口**：最左 `.oc-bb-start`（设置弹框齿轮只保存不录制，§13.1）。录制中变停止键，`is-recording` class 判态。
- 环绕方式三图标 `.oc-cap-icon`（平面=环形 / 多层=DatabaseOutlined / 全包裹=GlobalOutlined），`is-active` 蓝态；与右栏三按钮同真源（§35）。**4D 只显两图标**（无多层）。
- 暂停 / 列表（打开 FramesDrawer）。

**⑥ 录制设置弹框 RecordModal**（`RecordModal.tsx`）
- 3D/4D 页签；4D 配机位数量/层数/时间轴 FPS/动态来源；布局铁律 §14.7。
- **§62 4D 布局**：`动态来源` / `阵列与时间轴` 分组；机位数与时长只保留「胶囊 + 自定义」，且**自定义与输入框同槽互斥**（10/1.8 不再多占一行）；机位数单行 flex（4/8/12/16/24 + 自定义）；顶部「一键智能」条同时显示「建议 / 当前」，一键填入后变绿「已是推荐参数」（强制 dome）；机位清单 >8 台默认折叠；「时间轴」标签改「采样帧率」。
- 保存写 `recSettingsRef.current`（不触发录制）。透明背景开关（PNG alpha）在此 + output 面板。

**⑦ 抽帧抽屉 FramesDrawer**（`FramesDrawer.tsx`）
- 三页签：帧列表 / 模型档案（AssetLibrary）/ 按机位导出。可拖拽宽。
- `locked` prop：录制中禁 ZIP/MP4/按机位导出（§33，打包会争抢 spark 队列）；但**档案浏览与套用入口不受 locked 禁**（套用由 `applyProfile` 自己的 recording 守卫拦截，§37）。

**⑦-b 模型中心弹窗 ModelHubModal**（`ModelHubModal.tsx`，§40/§42）：从④ model 面板的「打开模型中心」入口唤起，无模型时首启自动弹。四个页签 = 上传（拖拽/Browse）/ 模型库（官方库三列网格）/ 批量链接（多行 URL）/ 工作区（本地档案）。**库/档案卡片：无边框海报即按钮（gap 5px），中央 ➕ 点击直接添加/套用，名称叠海报底部渐变遮罩；无 Modal 标题行，页签自解释**。纯 UI 外壳，零加载逻辑——全部回调到页面（loadByFile/loadFromLibrary/importUrls/applyProfile，均返回 `Promise<boolean>`）。**点击加载即显示 busy 遮罩，成功后弹窗自动关闭**（§43）；录制中 locked。

**⑧ 状态源与守卫总纪律**（接手改代码前必读）
- **所有参数写入口必须 `if (recording) return`**（豁免：全屏、抽屉只读浏览）。§37 曾抓到 `applyProfile` 是唯一漏网入口。
- **同一语义单真源**：画幅（options+ref 双写）、环绕方式（`wayOfTraj`/`wayFromLayout` 派生）、人形判据（`isTallAsset`）、冻结快照（写档案只读 `captureConfigRef`，不读实时 ref）。
- **异常路径**：captureFrame 有幂等 `restoreScene()` + try/finally（§37）；新增临时改场景状态的代码必须照此办理。
- 持久化：会话 `core/session.ts`（localStorage）、档案 `core/profiles.ts`（localStorage 索引 + IndexedDB 海报）、显示设置 `oc.viz.v1`、**手动锁 `core/locks.ts`（`oc.framingLocks.v1`，traj/rig/options 三组；「恢复智能自动填充」显式清锁）**。

### 3.16 近期变更速查（§32~§37 · 接手前先看这里）

| 轮次 | 主题 | 对开发者的关键影响 |
|:--|:--|:--|
| §32 | 底栏双图标快捷切换 | 底栏从只读展示变可点切换；后被 §35 三图标取代（本轮 capicon/trajui 探针已淘汰）|
| §33 | 代码质量全面审查 | 画幅改 `changeAspect` 双写；录制守卫补齐；死代码删除（见下方"已删除 API 清单"）|
| §34 | Shift 锁等比缩放 | 缩放实现在 CaptureViewport mount effect；`window.__ocTc` 调试句柄 |
| §35 | 环绕方式三选一 | **信息架构重构**：三按钮取代旧三层控件；`TRAJ_WAYS` 取代 `TRAJ_PRESETS`；取景框暗遮罩删除；spark 出帧逐帧自愈 |
| §36 | 行业建议反审查 | 行业热点 4 项建议全砍（热力图/dHash/曝光三段/mask 目录）；修 ZIP 虚假声明 + 文档漂移；P0-1 人形判据、P0-2 三点布光已落地 |
| §37 | 全模块 QA 真 bug 修复 | 9 处真 bug 修复：captureFrame try/finally、applyProfile 录制守卫、写档案冻结快照、预览链泄漏、RT/viz 资源释放、换模型手柄重挂、IR 幽灵引用、帧数预览漂移、人形判据单一真源 |
| §38 | 画质提升（只往上） | 离屏出帧开 MSAA 抗锯齿（samples=4，与观察画布对齐）；默认出帧 720p→**1080p**；画质护栏文案。**红线：任何自动化不得降分辨率/切 JPEG/加滤镜** |

**⛔ 已删除 API 清单（旧文档/call 若引用会编译失败，勿再使用）**：
- `core/trajectory.ts`：`TRAJ_PRESETS` / `TRAJPresetKey` / `matchPreset` / `capModeFromTraj` / `SimpleCapMode` / `distOverride` 参数 → 用 `TRAJ_WAYS` / `wayOfTraj` / `applyWay`。
- `core/rig.ts`：`capModeFromLayout` / `RIG_LAYOUT_OPTIONS` / `rigTotalFrames` → 用 `wayFromLayout`。
- `core/diagnostics.ts`：`ocGuardReThrow` / `ocGuardSoft` → 用 `ocFail` / `ocSoft`。
- `core/motion.ts`：`motionSourceLabel` / `motionSummary`；`core/quality.ts`：`framingRisk`；`core/types.ts`：`CaptureProgress`。
- 视口句柄：`getMotions` / `setBackground` / `setStageClean` / `refreshFreeze` / `snapshot` / `dispose`（dispose 冗余，卸载 cleanup 已处理）。

**✅ 探针基线**：310 断言（按 §7 表分项实测求和；旧版演进链有累加误差已校正）。新增 `_probe_qafix_core`/`_probe_qafix2_core`（纯函数，node 直跑）+ `_probe_qafix_ui`/`_probe_quality`/`_probe_quality_pixels`/`_probe_modelhub*`×3/`_probe_hub_autostart`/`_probe_ui_fix41`/`_probe_ui_fix42`/`_probe_ui_fix43`/`_probe_race_loadmodel`/`_probe_codequality45`/`_probe_codequality46`/`_probe_4d_sphere47`/`_probe_autofix48`/`_probe_training_light50`/`_probe_rigpanel_light52`/`_probe_ui_full55`/`_probe_framing_video56`/`_probe_qa57`/`_probe_probe58`/`_probe_qa59`/`_probe_qa60`/`_probe_zip_paths60`（浏览器+源码断言）。淘汰：`_probe_capicon` / `_probe_trajui`（被 way3 覆盖）/ `_probe_rignote`。注：`_probe_stylemap` 依赖动态模型库 X Bot chip 加载，偶发数据未到导致卡在 segmented 定位；§47 已用 sphere47 纯函数探针覆盖 setRigLayoutStyle 参数口径。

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
| 3D 环绕三方式（平面/多层/全包裹，参数有出处） | ● 达标 | §35 信息架构重构：意图词命名 + 一行三按钮 + 字段按方式显隐；行业区间对齐，人形取景判据已落地（§36）|
| 导出契约（COLMAP/metadata/视频） | ● 达标 | 字段完整可喂下游；缺深度/mask 与流式大容量导出 |
| 动态来源 | ● 达标 | 骨骼+程序化覆盖主流；缺物理模拟与多 clip 拼接 |
| 灯光 | ● 达标（2026-11-16 纠偏） | **三点布光已落地**：ambient/key/rim 三灯（CaptureViewport.tsx 中 `rimLightRef` 对应的真实 DirectionalLight）+ 三档预设（Panels.tsx `light.three` 0.5/1.4/1.2）+ 档案持久化；HDR 环境贴图**暂缓**——下游 4DGaussians/EasyVolcap 官方契约不消费 HDR，单套素材内光照必须恒定（§36 反审查）|
| 取景判据 | ● 达标（2026-11-16 纠偏） | **人形判据已落地**：`quality.ts` 的 `isTallAsset()` 单一真源（heightFill≥0.6 且 bboxH/bboxW>2 时不按面积误杀），`frameVerdict` 与 `autoFrameStep` 共用（§37 收敛）；GUIDE 旧版标「待补」属文档漂移（§36 反审查）|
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
| `_probe_quality` | 7 | §38 画质：默认1080p/三档预设SD·高清·4K/出帧PNG无损/MSAA maxSamples=4( hook renderbufferStorageMultisample 实测)/模型加载/页面无错误 |
| `_probe_quality_pixels` | 6 | §38 像素级：纯色帧36864px精确=#3c78d8(PNG真无损/无tone映射扭曲)/场景帧1795中间灰阶(AA生效)/MSAA下渲染管线正常/页面无错误 |
| `_probe_qafix2_core` | 9 | §39 会话结构校验：合法保留/captureHeight 4种损坏值(null·字符串·越界·负数)丢弃/fovDeg越界丢弃非损坏项保留/traj·rec非对象丢弃/版本不符拒绝/JSON损坏安全降级 |
| `_probe_modelhub` | 12 | §40 模型中心：入口按钮/四页签/默认上传页/拖拽区+真实格式(无FBX·STL·USDZ)/批量链接框+空提示/库页/工作区页/录制态/无错误 |
| `_probe_modelhub_import` | 4 | §40 批量链接真实加载：多行解析+非法行过滤/真实加载模型/导入后清空/无错误 |
| `_probe_modelhub_upload` | 3 | §40 本地上传：Browse files 选 GLB 真实加载/模型名更新/无错误 |
| `_probe_hub_autostart` | 7 | §40 首启引导+透明框：首启自动弹/宽660/半透明+blur毛玻璃/关闭不再弹/有缓存模型恢复不打扰/无错误 |
| `_probe_ui_fix41` | 9 | §41 三处UI修复：恢复无重复toast/录制弹框垂直居中不遮胶囊/模型中心宽560+拖拽区189紧凑/无错误 |
| `_probe_ui_fix42` | 8 | §42 卡片精简：无标题行/关闭X可见/三列网格/海报即button+中央➕/无底部添加按钮/点海报真实加载/无错误 |
| `_probe_ui_fix43` | 8 | §43 卡片无边框+反馈闭环：gap5px/无card容器/名称叠海报absolute/加载busy遮罩/成功后自动关弹窗/本地上传同样关/无错误 |
| `_probe_race_loadmodel` | 5 | §44 换模型并发竞态：单次count1/并发两次count1(延迟2.5s强制重叠窗口)/连续三次count1/hasModel一致/无错误；对照实验禁用令牌→count2复现 |
| `_probe_codequality45` | 9 | §45 工具调用质量复核：loadModel返回true/false/.txt被拦截+提示/连点仅1遮罩+模型数1/搜索令牌无崩溃/无错误 |
| `_probe_codequality46` | 7 | §46 二轮审查：坏模型返回false+场景count0+hasModel false+getBounds null+变换手柄收起+页面按钮复位+无错误 |
| `_probe_4d_sphere47` | 7 | §47 4D球体包裹：12台顶层45°/24台[-15,15,45]/tierCount5自定义/elevMax75可扩/环线=层数/顶层圈1.54<底层2.10收口/无错误 |
| `_probe_autofix48` | 6 | §48 质检自修复：真实像素计算cover0.039+verdict/档案autoFixed存取读回/开关默认开/无错误 |
| `_probe_video_ghost` | 0 | §49 视频残影机制实证（纯验证脚本，非断言探针）：透明帧不清屏残留红255,0,0→清屏0,0,0 |
| `_probe_training_light50` | 5 | §50 训练灯光：默认开/金属模型亮度110脱离死黑/开关可切回/无错误；另有lighting_research实验对比4方案 |
| `_probe_shared_material51` | 0 | §51 共享材质bug机制实证（不计断言）：旧算法metalness1.0→0.09还原只到0.3,新算法→0.3还原回1.0 |
| `_probe_rigpanel_light52` | 6 | §52 4D右侧参数实时调控(机位数12→8画布同步)+训练/展示灯光双模式真实生效(亮度138→180→145)+主光角度+无错误 |
| `_probe_qa54` / `_probe_qa54_rig` | 5 | §54 审查修复验证(机制探针)：训练模式灯光控件真实生效1→1.5/模式往返真源保持/radiusOverride不吞微调 |
| `_probe_ui_full55` | 12 | §55 完整界面端到端：左侧5功能切换+顶栏画幅/grid+3D参数改帧数80→34+4D机位12→16+布局层数2+底栏同源+灯光1→1.5+3D/4D参数隔离+无错误 |
| `_probe_framing_video56` | 9 | §56 取景反推(覆盖10%→factor0.471/预期45%,过大/合格/全黑分支)+视频看门狗stop后武装+timeslice+无8s误判+合成不报超时 |
| `_probe_qa57` | 8 | §57 五轮审查修复：高瘦资产覆盖低不误拉近/合格边缘0.16-0.70不提示/真偏小factor0.471/过大1.414/kind正确/重录带完整rec配置 |
| `_probe_probe58` | 6 | §58 触边根因：预检采样覆盖全部4层(旧漏45°)+背面半球(旧全正面)+触边低覆盖给消矛盾建议+正常覆盖保持原建议 |
| `_probe_qa59` | 8 | §59 七轮审查：cover过大→拉远(旧错误拉近)/覆盖过小→拉近/高瘦cover<0.06双判据豁免/极点只1机位不重复/autoFrame用单一真源+best记录 |
| `_probe_qa60` | 8 | §60 八轮审查：COLMAP 3D路径带images/前缀+mixer钳制dur-1e-4+persist失败不删旧图+排除项(JPEG无扩展名/垂直FOV)未误改 |
| `_probe_zip_paths60` | 3 | §60 zip路径自洽：修复后COLMAP NAME全命中包内文件/修复前裸名找不到(真bug铁证)/transforms追加.png命中 |
| **合计** | **310** | 全绿 = 基线达标（按上方 43 行断言探针求和；§49/§51/§54/§60-mixer 机制验证不计入）|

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
- [ ] 跑活跃探针确认 310 断言全绿（§7 表，按分项求和）
- [ ] 新功能先过 §1 判定规则 → 设计写进 DESIGN.md 新小节 → 编码 → 写探针实测 → `tsc -b` + `npm run build` → feat/docs 分离提交 → PR
- [ ] 改 ZIP 契约字段时同步 §15.5 表格与 `_probe_qa` 断言
