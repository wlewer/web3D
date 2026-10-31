# 微尘颗粒点云——demo 权威实现 vs 引擎 L1-L4 详细代码逻辑分析

> 版本 v1.0 ｜ 2026-10-19
> 基准参照：`/test/spark-lod-demo`（`SparkLodDemo.tsx` + 产品级共享模块 `pointCloudSkeleton.ts`）
> 现状对象：viewer26 引擎四层渐进（quad/meta/SOG 路线 `m14/m15`；LOD/octree 路线 `m27`）
> 目的：回答「demo 这种『微尘颗粒均匀点云 → 逐渐写实』，跟我们 L1-L4 到底哪里不通、如何打造」

---

## 0. 结论摘要（先给答案）

| 问题 | 结论 |
|:---|:---|
| demo 效果为什么「干净、有颗粒立体感」？ | 因为它用的是 **真硬点原语**（POINTS + z-buffer 最近者赢、**不叠层**）+ **屏幕双钳制点径（1.3~2.5px，任何距离恒定）** + **均匀生长（文件序/洗牌序，逐步增长点数）** + **覆盖率闭环（按目标覆盖率反推点径）**。 |
| 我们的 L1-L4 哪里不通？ | 我们**没有 POINTS 原语层**：微尘态是「把**真高斯缩到 wbDepth×0.0027**」再靠 alpha 裁剪硬化。软高斯的**混合叠层**是 primitive 固有行为 ⇒ 高密度模型（300 万点）填充后段仍会**叠成白膜**（这正是你截图「一坨一坨模糊」的物理根源）。 |
| 那之前四刀白做了吗？ | **没有白做**，四刀分别修的是「交接时刻太长」「软边饱和」「显形波源不在镜头视点」「外景回归」。它们把观感从「糊团」推到「颗粒可见」，但**天花板仍在 primitive 差异**上。 |
| 最快达成 demo 观感的技术路径 | 按 2026-09-30 你自己的裁决：**在 viewer26 引擎内建 PlayCanvas POINTS 网格**（不是父页第二渲染器），L1/L2 由它渲染，末段与 splats 交叉淡化。这就是本计划要落地的东西。 |
| 跟图案系统的关系 | 已融合的图案系统（m22/m23/m28）决定「**哪些点先显形**」（rank/序），POINTS 层决定「**显形的点长什么样**」（硬点+屏幕钳制）。**两者正交、互不破坏**——m23 不需要改，只需 m22 多输出一条「CPU 可见的序」给 POINTS 层用。 |

---

## 1. demo 权威算法全解（`pointCloudSkeleton.ts`）

### 1.1 渲染原语：真硬点，不是缩小的高斯
```729:730:src/web-frontend/src/components/3d/utils/pointCloudSkeleton.ts
this.points = new THREE.Points(geom, mat);
this.points.frustumCulled = false;   // drawRange 动态增长，包围球不更新会导致误剔除
```
- 骨架 = `THREE.Points` + `PointsMaterial({ map: getDotTexture(), vertexColors: true })`（:751/:720）
- **硬点本质**：点片是各自独立的原语，写深度、不互相混合 ⇒ 天然保留暗隙（= demo 的「颗粒感/立体感」的物理来源）。

### 1.2 点径管线（屏幕空间双钳制）
```1395:1420:src/web-frontend/src/components/3d/utils/pointCloudSkeleton.ts
mat.size = baseSize × gain × (hold ? holdScale : 1)   // syncDotSize：世界点径唯一出口
… refreshDotSize() / 首次 flush 定标 → calibrateSkeletonPointSize(baseDiag)
```
屏幕端双钳制（demo 面板默认值即口径）：
- **`uMaxPtPx`（颗粒粗细主控，demo 默认 2.5px）** —— 上限
- **`uMinPtPx`（亚像素兜底真源，demo 默认 1.3px）** —— 下限（防止远处点被压成亚像素灰雾消失）

### 1.3 均匀生长（逐帧推进索引数）
- `reveal(i)`：把第 i 点追加进 `idxArr`，`revealed++`（`seen[]` 幂等守卫）
- 顺序主通道 `pushBytes()`（:805，stride 切分 + `carry` 跨块残尾拼接 :808-869，160ms 节流刷新 :873-876）
- 采样通道 `pushSampleAt()`（:886，分级体素去重 `tryAdmitTiered` :898）
- 生长速率：`FILL_BATCH_BASE = 60_000` 点/秒 × `progressiveSpeed`（:414/:415/:401）

### 1.4 颜色来源
- 底座预填**薄膜灰白** `DUST_COLOR_LINEAR`（:698/:714）
- **仅顺序通道**把点改写成**真实每点色**（f_dc 反解 + `liftColor`，:829-837）
- 薄膜/采样通道**刻意不写颜色** ⇒ L1 保持纯净白颗粒

### 1.5 密度自适应收细 + 覆盖率闭环（demo 观感核心）
```1516:1568:src/web-frontend/src/components/3d/utils/pointCloudSkeleton.ts
k = √(n₀ / max(n₀, revealed))                        // 点越多 ⇒ 点越小
uMaxPtPx = max(minPx, maxPx · max(DENSITY_THIN_FLOOR, k))
```
```1658:1671:src/web-frontend/src/components/3d/utils/pointCloudSkeleton.ts
density = revealed / silPx                             // 点/像素（silPx 优先用实测真值）
px = √(−4·ln(1−cov) / (π·density))                 // 由目标覆盖率反推点径
uMaxPtPx = min(maxPx, max(FILM_MIN_PX, px))
uMinPtPx = max(minPx, min(FILM_MIN_PX, px))
```
- `FILL_TARGET_COV = 0.8`（覆盖 ≥80% 才进下一层）
- 纹理层：`TEXTURE_FINE = 0` ⇒ **只收细不放大**（轮廓不退化）

### 1.6 阶段交接（交给 splat）
- L3 纹理浮现：`startTexturePhase(ms = 1400)`（:1434，easeOut :1451）
- L4 接管：`startColorRamp()`（:274）— `packed.numSplats` 从 `total × 0.1`（`FILL_WATER_HEAD` :431）按 `RAMP_STEPS = 120` 档推到 total（:333-336），时长 `rampMsFor(total)/speed`（:299，基准 9000/6000/3800ms :456）
- 骨架让位：`opacity = skOpacity × (1 − e)`（**第一帧起连续让位**，不是到 0.85 才让）
- 兜底：`fadeOutAndDispose(2200ms)`（:1686）→ `fadeOutPoints()`（:231）

---

## 2. 引擎 L1-L4 现状全解

| 模块 | 职责 | 关键位置 |
|:---|:---|:---|
| **m15-wb-skeleton** | **四层时间轴唯一真源**（L1 骨架 → L2 填充 → L3/L4），向 `window.__wbPhase` 广播 `phase/revealK/tone/skelScale/colorMix` | `SKEL_HANDOVER_P=0.85`、:104 `SKEL_DUST_SCALE=0.05`、:108 `DUST_COLOR_TINT=0.35`、:92 `TONE_GAMMA=1.5`；广播 :396/:443/:471 |
| **m14-wb-reveal** | quad 路线运行时注入：显形闸门 `uRevealK`/哈希 `uWbHash+uRevealP`/尘埃 `uWbDust`/硬化 `uWbDustClip`/径向闸门 `uWbFocus+uWbRadius` | `injectCornerVS` :362-409、`updateRadial` :727-819、`pushUniform` :602-708 |
| **m10-renderer** | `Viewer` 类持有 `app/root/sceneBound`；**sceneBound 两级稳健紧凑化**（去飞点） | class :152、:168、:254、紧凑化 :336-417 |
| **m25-fit** | 直开引擎页时按 `resource.centers` 分位自举取景（**centers 读取先例**） | :95-108 |
| **m22/m23/m28** | 图案：m22 序纹理（`uWbOrder`）、m23 策略注册表（radial/ring/grid/wave…）、m28 插件式门面 | m28 :134 `window.__wbPattern` |
| **m17-wb-loop** | wb 会话期间 rAF 强制 `app.renderNextFrame=true`，防按需渲染冻结时间线 | :97-112 |

### 2.1 当前四层观感链路（已修四刀）
```
m15 时间轴 (prog)
  ├─ r2 水位: skelFrac → count        显形点数
  ├─ skelScale: 0.05 钉住 →末段15% ease→1   ★ 第一刀：交接时刻后移
  ├─ tone: 0.4→1 (γ1.5)                 色调回升
  └─ colorMix: 0.35→1                灰白→真实色
        ↓ m14 pushUniform
  shader: 尺寸 = mix(wbDepth×0.0027, 真尺度, smoothstep(0.60,0.95,wbD))
          alpha *= mix(0.60, 1.0, 同窗)          ★ 第二刀：尘埃硬化
          径向闸门: focus=镜头视点, radius=maxR×(6%+94%ease)  ★ 第三刀
```
- **天花板的物理根因**：`真高斯缩点` 仍参与 alpha 混合 ⇒ 300 万点填充后段叠层饱和（实测：钉尘高水位 luma 29→交接 85，白膜仍主导）。demo 的 POINTS 不混合 ⇒ 同样点数下保持暗隙。

### 2.2 引擎侧挂载点结论（可行性硬证据）
- **app / root / gsplat resource 归属**：`m10-renderer.js` 的 `Viewer` 类（:152/:168）；gsplat entity 在 `m12-entry.js:32/:62`。
- **每帧钩子（4 个可用）**：
  | 钩子 | 位置 |
  |:---|:---|
  | `GSplatQuadRenderer.prototype.frameUpdate`（quad 路线事实标准） | `m14-wb-reveal.js:821`，包裹 :824-865（tick :850 → patch :853/:858 → updateRadial :863 → pushUniform :864） |
  | `app.on('update')` | `m10-renderer.js:288-301` |
  | `app.on('prerender')` | `m10-renderer.js:303-305`（`voxelOverlay.update()` 先例） |
  | m17 rAF 强制出帧 | `m17-wb-loop.js:97-112`（`renderNextFrame = true` :105） |
- **POINTS 渲染先例**：**mods 里没有**（`gl_PointSize` 仅命中注释 m14:309/:367、m15:11/:74；vendor 内部 `RENDERSTYLE_POINTS=2` 是引擎自带样式，非 mods 可复用代码）⇒ **POINTS 层属新建模块**，无历史包袱，但需自写创建/销毁/显形调度。
- **推荐落点**：entity 创建与 quad 路线钩子同处（m12 建 entity / m14 的 `frameUpdate` 包裹），每帧只读 `resource.centers`（m25-fit.js:95-108 同口径），不新增渲染器。

---

## 3. 逐项差异表（demo vs 我们）

| # | 维度 | demo（权威） | 我们（现状） | 差距性质 |
|:--|:--|:--|:--|:--|
| 1 | **渲染原语** | 独立硬点（POINTS，z-buffer 最近者赢） | 真高斯缩点（软边 alpha 混合） | **primitive 级**（天花板所在） |
| 2 | **叠层行为** | 不叠层 ⇒ 暗隙天然保留 | 叠层累积（0.6³≈0.94）⇒ 白饱和 | 已用 DUST_CLIP 压制，**未根除** |
| 3 | **点径控制** | **屏幕双钳制** 1.3~2.5px（距离无关恒定） | 深度比例 `wbDepth×0.0027`（≈2px，**无 min/max 屏幕钳制**） | 缺屏幕钳制 ⇒ 远近颗粒粗细失控 |
| 4 | **生长方式** | 逐帧增长点数（60k/s），**顺序/洗牌均匀** | 显形序闸门（hash/索引）+ 径向波 | 语义不同：demo 是「生长」，我们是「闸门」 |
| 5 | **密度自适应** | `k=√(n₀/N)` 随点数自动收细 | **无** | 缺失 ⇒ 点密时必然糊 |
| 6 | **覆盖率闭环** | 有（`calibrateFilmCoverage`，目标 ≥80% 反推点径） | **无** | 缺失 ⇒ 不同模型观感不一致 |
| 7 | **颜色** | 底座灰白；顺序通道改写**真实每点色** | 灰白+暖调掺色（colorMix 0.35→1） | 一期沿用灰白暖调；**二期**上真实色 |
| 8 | **交接** | 骨架 opacity 连续让位 + splat 水位渐现 | sk 末段 15% ease + alpha 同窗 | 已基本对齐 |

---

## 4. 移植映射（demo 概念 → 引擎侧落点）

| demo 概念 | 引擎侧实现落点 | 说明 |
|:--|:--|:--|
| `THREE.Points` + `PointsMaterial` | **`pc.Mesh` + `PRIMITIVE_POINTS` + 自定义着色器**（新建 `m31-wb-points.js`） | 必须新建，mods 无先例 |
| 每点坐标 | `resource.centers`（真实坐标 Float32Array） | m25-fit.js:95-108 同口径已验证可读 |
| `uMinPtPx/uMaxPtPx` 屏幕双钳制 | shader vertex 端 `gl_PointSize = clamp(投影点径, uMinPtPx, uMaxPtPx)` | demo 口径直译 |
| 密度自适应收细 `√(n₀/N)` | JS 侧每帧按 revealed 算 `uMaxPtPx` | m15 时间轴提供 revealed |
| 覆盖率闭环 | 二期（`_diag_dust` 已有 grain/luma 测量可复用作度量） | 一期先固定点径 |
| 骨架保持/释放（hold/silhouetting） | 对应 m15 的 L1 plateau / released | 已有 |
| 交叉淡化交棒 | POINTS 层 alpha 1→0 + splat 尺寸/alpha 同窗交还 | 复用现有窗口 |

---

## 5. 技术可行性分析

### 5.1 已具备（低风险）
- `getApplication()` 全局取 app、root；`resource.centers` 真实坐标（m25/m18/m23 已在用）。
- 每帧钩子现成（m14 `frameUpdate` / `app.on('prerender')` / m17 强制出帧）。
- 四层时间轴真源（m15 `__wbPhase`）与图案融合（m22/m23/m28）已稳定。
- 已有诊断脚本：`tests/_diag_dust.mjs`（grain/luma 四点）、`_diag_cam.mjs`（相机轨迹）、`_diag_bound.mjs`（sceneBound）。

### 5.2 风险与对策
| 风险 | 等级 | 对策 |
|:--|:--|:--|
| PlayCanvas 自定义 shader 写 `gl_PointSize` 在某些变体不生效/编译失败 | 中 | fail-soft 包裹；注入前校验锚点；失败⇒自动回退现有四刀观感（高斯尘埃坡道） |
| 300 万点 positions VB（36MB）+ 洗牌索引（12MB）内存峰值 | 中 | 分块写入；LOD 路线按瓦片追加（天然增量） |
| POINTS 层与 splat 层叠影 | 中 | 尘埃期对 splat 下发「让位闸」（复用 uWbDust 通道），L4 前彻底移除 |
| 与图案系统（m22/m23）耦合被破坏 | 低 | 二者正交（分支①=序，分支④=尘化尺寸）；m23 不动，只在 m22 输出面加一条 CPU 可见序 |
| 老模型（无 camera_params）取景不一致 | 低 | 契约行为（自动取景），用户重存即修正；不在本计划范围内 |
| 后台标签页/无头环境 rAF 冻结 | 低 | 生长调度走**时间驱动**（demo 亦用定时器而非 rAF，:2045-2059 教训） |

### 5.3 性能预算（目标）
- 顶点：≤ 3.5M POINTS（库内最大 435M 模型实测同规模可行）
- 单帧新增：≤ 60k 点 × 倍速（demo 口径），节流刷新 160ms
- 显存：positions 36MB + index 12MB（一次性，L4 后释放 index/positions）
- L4 终态：**逐位不变**（grain 0.091 / 均亮 152.3）——本计划红线

---

## 6. 验证口径与达标线

| 工具 | 判据 | 达标线 |
|:--|:--|:--|
| `tests/_diag_dust.mjs` | L1plateau / L2dust / L2mid / L4 四点 `grain` + `meanLuma` | L2 段 grain 明显回升（向 demo 0.545 量级靠），**L4 逐位不变** |
| `tests/probe.mjs`（规则230） | C1 镜头 / C2 机位 / C4 揭幕 / P1-P4 观赏 | 双路线（quad+LOD）全绿 |
| `tests/_diag_cam.mjs` | 相机轨迹 | 保存镜头精确应用、无漂移 |
| `tests/_diag_bound.mjs` | sceneBound | 撑爆型大幅收缩、阴性对照无回归 |
| 前端闸门 | `tsc -b` | 零红线 |
| 缓存纪律 | `grep _cb index.html` | 每次改 mod 必 bump；VIEWER_VERSION 同步 |

---

## 7. 分期任务清单（见任务板）

### 7.1 一期任务（已落地/在验证）—— 分阶段执行，每阶段回审前一阶段

**阶段 A｜分析文档（已完成）**
- A1 提取 demo 权威算法（硬点/双钳制/生长/收细/覆盖率/交接）
- A2 对照引擎现状逐项差异表
- A3 输出移植映射与分期计划（本文件）

**阶段 B｜引擎内 POINTS 层模块（已完成，默认关闭）**
- B1 新文件 `m31-wb-points.js`（单一入口，不散落）
- B2 数据源：读 `resource.centers`（与 m25-fit.js:95-108 同口径）
- B3 均匀生长：Fisher–Yates 固定种子洗牌索引 + 逐帧推进 `primitive.count`（顶点不重传，每帧 O(1)）
- B4 着色器：屏幕恒定硬点（minPx~maxPx 双钳制）+ 圆盘 mask
- B5 颜色：一期灰白暖调 `DUST_COLOR_LINEAR`（彩色二期）
- B6 交接：α = 1 − ease(skelScale 0.05→1)，与尺寸/alpha 同窗
- B7 fail-soft：centers 缺失/Buffer 失败/非高斯 ⇒ 层不启用，回退四刀观感
- B8 运维 API：`tune()` / `state()` + `DOT_SAFE_DOMAIN`
- B9 挂载：`index.html` 排在 m15/m27 之后；`_cb` 戳

**阶段 C｜接线与门禁（已完成）**
- C1 m14 `pushUniform` 加让位钩：`overrideRevealK()` ⇒ 接管期 splat 闸门 0（防双层叠影）；未接管 ⇒ null（零回归）
- C2 m14 `frameUpdate` 包裹内驱动 `sync(window.__wbPhase)`（quad 路线）
- C3 总开关缺省关闭 ⇒ 上线零回归；`?wbpts=1` 才启用（逃生口）
- C4 缓存串纪律：m14=20261019i、m31=20261019g、VIEWER_VERSION=20261019j；`grep _cb` 复核

**阶段 D｜验证（进行中）**
- D1 `tests/probe.mjs` 双路线全链闸门（镜头/揭幕/缓存/观赏）——**已恢复全绿**
- D2 `tests/_diag_dust.mjs` 四点 grain/luma：确认 L4 逐位不变（基线 grain 0.091 / luma 152.3）
- D3 `tests/_diag_cam.mjs` 相机轨迹：保存镜头精确应用、无漂移
- D4 `tsc -b` 零红线——已过

### 7.2 E0｜隔离验证结果（已执行，结论：**当前实现不可用**）

| 项 | 结果 |
|:--|:--|
| 开启方式 | diag `--pts` ⇒ `sessionStorage.__wbPointsOn=1` |
| 模块加载 | ✅ `就绪` |
| 自定义 shader 编译 | ✅ `🧩 shader 已编译 name=wbDustPoints` |
| 层挂载 | ✅ `已挂载（点数=3,000,000）` |
| **实际出画** | ❌ **崩溃**：`TypeError: Cannot read properties of undefined (reading 'failed')` at `ForwardRenderer.renderForwardInternal` (vendor-engine.js:24457) |
| 连带后果 | 让位闸已隐藏 splat 层 ⇒ **全屏黑**（比原观感更糟） |
| 判定 | 手写 `new Shader(device,{...})` desc **缺引擎必需字段**（引擎内置 POINTS 走 `prepareRenderState` 造 `primitive[2]`，非裸自定义 shader），**不可灰度**，保持默认关闭 |

**正确技术路径（已改写实现）**：放弃手写自定义 shader，改用**引擎自带的点渲染样式** ——
`Mesh.primitive[RENDERSTYLE_POINTS(2)]` + `Mesh.prepareRenderState()`（引擎内部已铺好该路：
`vendor-engine.js:18621 prepareRenderState` / `MeshInstance.renderStyle` setter :19515），
无需第二份 GLSL、无需复制几何（省 48MB），天然满足「单渲染器」裁决。
m14 的尘埃坡道/硬化/径向闸门继续负责「尘态尺寸与显形序」。

**当前状态**：m31 已按该路径重写 + quad(m14) 与 LOD(m27) 双路线接线完成；
**但渲染效果仍未通过 E0 复验** ⇒ 保持 `?wbpts=0` 默认关闭，生产链路零回归
（`tests/probe.mjs` 双路线：狮子山 r=0.67、日晷 r=1.62 全绿）。

### 7.3 二期任务（待 E0 复验通过后启动）

- E1 **真实每点色**：解码 SOG `sh0`（量化 + `liftColor`）⇒ 彩色颗粒（demo 观感关键项）
- E2 **覆盖率闭环**：移植 `calibrateFilmCoverage`（`px = √(−4·ln(1−cov)/(π·density))`，目标 cov ≥ 0.8）
- E3 **LOD/WGSL 路线接入**：m27 瓦片节点 centers 追加入池 + WGSL 尘埃让位闸（同口径）
- E4 **静态格式（spz/splat）路径**：确认 showcase 静态入口已启用共享管线（无需改造，仅验收）
- E5 **灰度开关**：`?wbpts=1` 生效后按模型灰度，达标转默认

---

## 8. 自动化执行机制（无人值守）

| 环节 | 载体 | 说明 |
|:--|:--|:--|
| 计划方法 | `spec-driven-development` skill | Requirements → Design → Tasks 三阶段，阶段间强制 review 门 |
| 阶段回审 | 每阶段开工前**重读上一阶段落地代码 + 重跑验证 + 复核结论` | 规则 220 |
| 代码质量 | `web3d-quality-reviewer` subagent | P0/P1/P2 审查清单 |
| 功能闸门 | `tests/probe.mjs`（规则 230） | 唯一标准探针；禁改口径 |
| 取证脚本 | `_diag_dust` / `_diag_cam` / `_diag_bound` | 只在**不改判定口径**前提下补采样点 |
| 缓存纪律 | `_cb` bump + `VIEWER_VERSION` 同步 | 每次改 mod 必做 |


- **一期（本次）**：分析文档 + `m31-wb-points.js` 引擎内 POINTS 微尘层（灰白暖调）+ quad/LOD 双路线接线 + 运维调参 API + 全链验证 + 规范注解/记忆。
- **二期**：SOG `sh0` 量化解码取每点真实色（彩色颗粒）+ 覆盖率闭环（`calibrateFilmCoverage` 移植）。
