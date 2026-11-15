# showcase 模型加载与四层渲染闭环规范 v1.1

> 创建日期：2026-10-13 ｜ 更新：2026-10-17（新增第 6 节「镜头单一真源与 src 稳定性」——第三处同型缺陷收口后固化为契约）
> 适用范围：`src/web-frontend/src/showcase/**` + `src/web-frontend/src/components/stream/**` + `backend/static/supersplat-viewer26/mods/**`
> 定位：**闭环保护规范**。任何涉及网格列表、海报揭幕、四层渐进、图案切换、相机交互的改动，改前读本文件、改后跑第 4 节闸门。

---

## 0. 一句话总纲

> 用户从网格点开一个模型，到能自由操控，中间是一条**不能断的链**：
> `网格卡片 → 详情 iframe → 海报 → L1 微尘 → L2 填充 → L3/L4 写实 → 图案切换 / 单击对焦 / 双击飞近 / 滚轮缩放`
> 链上任一环被改坏，用户看到的就是"黑屏 / 糊团 / 切图案没反应 / 拖不动"。**非 LOD 与 LOD 两条路线共用这条链，只是渲染后端不同。**

---

## 1. 网格层契约（列表数量与懒加载）

| 项 | 契约 | 代码位置 |
|:---|:---|:---|
| 数据源 | `GET /api/v1/models/public?page=N&page_size=M`，后端 `page_size ≤ 100`、`data/total/page/page_size/total_pages` | `backend/app/api/v1/models.py:93` |
| 分页 | **禁止**一次性 `page_size=100`（库内 199 条、approved 189 ⇒ 100 是**上限截断**，不是真实数量） | `ShowcasePage.tsx` `loadModelsPage()` |
| 每页 | PC 24 / 移动端 12（`GRID_PAGE_SIZE`，`max-width:820px` 判定） | 文件顶部常量 `GRID_PAGE_SIZE` |
| 触发 | 滚动容器 **`.app-main`**（不是 body！`App.css:47` 有 `overflow:auto`）距底 800px 预取下一页；首屏一屏放不满时自动补页 | 滚动 `useEffect` |
| 总数显示 | 用后端 `total`（真实库内数量），**不用** `models.length` | `setModelsTotal` / 底部文案 |
| 缩略图 | 卡片 `<img loading="lazy">`（已有，勿删） | `ModelCard` |
| 预取 | LOD 包悬停预热最粗层（`showcase/utils/lodPrefetch.ts`），瓦片响应头 `immutable 86400` ⇒ HTTP 缓存预热即可，无需 Service Worker | `lodPrefetch.ts` |

**踩过的坑**：IntersectionObserver 以视口为 root，内层 `.app-main` 滚动时不可靠 ⇒ 用 scroll 事件监听双容器。

---

## 2. 非 LOD 闭环（sog 单级 / meta.json 流式 / bundle）

| 阶段 | 契约 | 关键实现 |
|:---|:---|:---|
| 起播 | 海报揭开那一刻 = 四层演出起点（不早不晚） | `ShowcasePage` `revealPoster()` ↔ `wb:stage`/`first-frame` |
| L1 微尘 | `dust=0.05`、`colorMix=0.35`、`tone=1`（灰膜微尘） | `m15-wb-skeleton.js` 时间轴标定 |
| L2 填充 | `tone 0.4→1`、`colorMix 0.35→1`、`dust 0.05→1` | 同上（spanMs 可按 `?wbspeed` 调） |
| L2 尘埃→写实交接 | **`SKEL_HANDOVER_P=0.85`（m15 与 m27 必须同值同改）**：填充前 85% `dust` 钉在 0.05（纯尘埃，轮廓以颗粒点云长满），末段 15% 快速 ease 到 1 | `m15` L2 分支 / `m27 setPhaseFromProgress` |
| L4 满模 | `dust=1 / colorMix=1 / tone=1`，`numSplats` 不钳制 | m13 `disable()` |
| 图案切换 | m24 面板 → `m28-wb-pattern-dispatch` → m22/m23（quad/GLSL 路线）→ 重播四层 | `__wbPattern.setStrategy(k)` |
| 操控 | **全权交还引擎原生**：单击对焦 / 双击 orbit 内飞近（不切 fly）/ 滚轮 zoom；代理层纯透传、禁止合成 pointerId | `iframeCameraProxy`（见记忆 `feedback_camera_fx_interactions`） |

**铁律**：
1. 四层时间轴的 `count` 必须来自**整模型全量**（实测非 LOD 599 万），单瓦片 count 会导致巨矩形/钳制尘点。
2. `BlendState` 等引擎只读对象禁止 `copy` 复用（曾引发 `Cannot assign to read only property 'target0'`）。
3. 文字/尺寸/色调三通道的默认值必须"不调制"（1.0），保证未注入路径零影响。
4. **尘埃→写实交接必须钉在填充末段（#颗粒膜，2026-10-19）**：
   - **病灶（真 GPU 实测，tests/_diag_dust.mjs）**：旧曲线 `dust=0.05+0.95×ease(p)`（近线性）用填充期 ~35% 的时间匀速穿过 shader 交接窗 `smoothstep(0.60,0.95,sk)` ⇒ 该窗=「半大不小团块」，实测 L2 中段 grain=0.076 **低于 L4 终态 0.091**（膜成了全流程最糊阶段）——用户实锤「一坨一坨模糊、没有轮廓颗粒点云立体感」。
   - **demo 权威语义**（pointCloudSkeleton.ts）：薄膜**全程保持均匀尘埃**（水位照常长满 ⇒ 密集颗粒膜），只在**末期很短一段**（startTexturePhase≈1.4s）收细转写实。2026-10-01 把 shader 窗口移到 0.60→0.95 只是必要条件，**m15/m27 时间轴必须同把交接压到末段**才算完整实现该裁决。
   - **判据**：skelScale 钉 0.05 直到填充 p≥0.85；L2dust 帧（钉尘高水位）显形前沿必须是离散颗粒而非团块；交接窗时长 ≤ 填充期 15%。
   - **★ 第三刀：尘埃硬化（2026-10-19 当日追加，`m14 DUST_CLIP=0.35` + `gsplatPS` 注入 `uWbDustClip`）**：
     交接时刻重排后钉尘高水位仍白饱和（实测狮子山 L2dust grain=0.061/luma=36 白膜）——根因是
     **软高斯叠层**（单点 α0.6，3 层即 0.94 饱和；demo=硬点 z-buffer 不叠层）。修法=尘埃期抬高
     引擎自带片元裁剪 `alpha < max(alphaClipForward, uWbDustClip) ⇒ discard`（高斯只画核心=硬点，
     **非改几何伪造圆点**，红线不破）；曲线 `clip = DUST_CLIP×(1−smoothstep(0.60,0.95,sk))` 与
     尺寸/alpha 同窗交还，L4 clip=0 逐位原生。**只打 GLSL**（quad/meta 路线强制 webgl=1；WGSL
     的 uniform 必须进 uniform 块结构，裸声明会编译失败，不冒险）。实测：L2dust grain 0.061→**0.189**、
     交接段 0.113→**0.240**，L4 终态逐位一致（零回归）。
   - **★ 第四刀：镜头视点优先（2026-10-19 当日追加，`m14 updateRadial` focus 升级）**：
     旧 focus 固定物体空间原点（2026-09-30 治外景黑屏的语义）对**内景/偏心原点**模型失效——
     好八连（.sog，d=3.55m 店内、原点在店外）显形波从原点长起 ⇒ 视野内容最后显形 ⇒
     L1/L2 前中期整屏黑（用户图3）→ 半径够到才见墙（图4「从镜头外到中心」）。
     修法=focus=**相机视线与 sceneBound 中心的垂点**（世界→物体空间逆变换，同空间原则）：
     外景垂点≈模型中心（09-30 修复不回退，狮子山实测 grain/luma 零变化）；内景垂点=眼前内容
     ⇒ 「从视野中心向外长」=用户口中的**以镜头坐标优先渲染**。实测好八连：海报让位
     17.6s→**13.3s**，揭幕帧 lit=0.25（原全黑）。兜底链：视点算不出⇒盒中心⇒原点；
     任何异常⇒radius=1e9 零回归。
   - **认知纠偏**：demo「膜 grain 0.545/均亮 115.4」是**薄膜刚成形（低水位稀疏帧）**的参照；填充后段「连成有色表面」本就是 demo 定义，勿拿终段饱和度当回归信号。高斯软边叠层在高密度模型上饱和成膜属 primitives 差异（demo=硬点 z-buffer，engine=软高斯混合），尘埃硬化（DUST_CLIP）就是引擎路径内的解法；若仍不足再评估「真 POINTS 层方案」，禁止改几何伪造圆点。
   - **★ 第五刀：POINTS 微尘层（`m31-wb-points.js`，2026-10-19 落地，见 §6.1 独立小节）**
   - **★ 相机≠海报的数据侧口径（2026-10-19）**：`camera_params=null` 但缩略图存在的存量模型
     （如诚品生活童装店），渲染走引擎自动取景（契约行为，C1 会报「拦截→自动取景」）⇒ 与海报
     视角不一致**不是代码 bug**（2026-10-17「写库失败只存缩略图」的遗留数据）。补救=在该模型
     目标视角点一次「保存」（缩略图+相机同写）；勿为此改回「写撑爆兜底相机」。

---

## 3. LOD 闭环（lod-meta.json / octree）

| 阶段 | 契约 | 关键实现 |
|:---|:---|:---|
| 快速揭幕 | 早揭闩锁：**1 个瓦片真完成 + 300ms** 即揭（比例阈值一律失效：430 节点模型在等待窗口内只完成 5 个；粗层单瓦片已是剪影级数据，揭幕即有内容、不黑屏） | `m27-wb-octree-fx.js` 早揭块（`_need=1`、`_late=300ms`） |
| 揭幕让路 | 揭幕瞬间 `assetLoader.maxConcurrentLoads=1` 持续 1.2s（同源 iframe 与父页同线程，解码长任务会饿死父页揭幕回调） | `revealNow()` |
| 四层 | **WebGPU**：m27 WGSL 注入（真 per-splat 图案，8 模式）；**WebGL2 回落**：m27 `pushGlslFallback` 推 m14 的同套 GLSL uniform（仅 random/radial 两种真图案） | `m27` / `m14.__wbRevealChunkFx` |
| 每帧推送 | **tick 必须同步推 uniform**（只 advance 不推 = 值永远停在首帧中性值，画面零调制） | `m27 tick()` |
| 推值契约 | `uRevealK=1e9`（分支③灭）、`uWbOrderReady=0`（分支①灭）、`uWbHash=1 + uRevealP=progress`（分支②哈希闸门，对每瓦片 splatId 序无关 ⇒ 均匀显形、跨瓦片一致） | `pushGlslFallback()` |
| 安全阀 | 四层未起播/NaN ⇒ 推中性直通值（`uRevealP=0` 会全灭黑屏）；位置类模式(2~8) 取不到相机矩阵(wbInvVP)时 JS 侧降到 hash(0)，防整屏算错 | 同上 |
| 图案切换 | `API.active = patched(WebGPU) ‖ _loaderRef(WebGL2)`；WebGL2 下切图案 = 四层重播（radial 真中心优先、其余退化 hash）；WebGPU 下 26 键映射到 8 可辨模式 | `m27 API.apply` |

### 3.1 ★ 数据铁律：`tree.bound` 必须反映主体尺度（LOD 闭环失效的头号根因）

> 2026-10-13 石头绿植园实锤：lod-meta 的 `tree.bound` 对角线 **2697 米**（对照正常模型 2 米）——
> 原始 PLY 训练数据的 floaters 撑爆包围盒 ⇒ 引擎 auto-fit 拉到极远 ⇒ **模型只占画面 5%**
> （海报撤了、四层 progress 在跑，但用户看到的是"小点+巨大模糊斑块"= 零观赏价值）。
> bound 收缩到 ±12m 后覆盖率 **5% → 95%**，海报撤后 1.0s 内即有 80% 覆盖点云 —— 全链闭环即刻恢复。

- **上传/转换链必须过滤 floaters**（`splat-transform -F`）后再产出 lod-meta；转换端点/管线挂载前先校验产物 bound：对角线 > 500m 且 DB 相机 distance < 100m ⇒ 拒收/告警。
- 存量坏 bound 模型的应急修复：备份后手工收缩 `tree.bound`（以 DB 相机 distance 反推主体半径，如 ±12m），秒级生效、可回滚（`lod-meta.bak2697.json`）。
- 引擎侧长期兜底（待做）：fit 前校验 bound 与实际瓦片 centers 的一致性。

**铁律**：
1. `STATE.patched` 在 **WebGL2 下恒为 true**（回读的是 WGSL 注册表，没人消费也算"注入成功"）⇒ 禁止用 `patched` 做二选一分支，GLSL 通道必须**无条件推送**。
2. `fileResources.size` 是"入队即占位"，**不代表完成**；真完成 = 值非 null。
3. `renderer.node` 是裸 `GraphNode("GSplatManager")` **不是 Entity** ⇒ 禁止 `node.gsplat.resource` 探测；用 `m16` 挂的 `__wbWorldRef.hasOctreeInstances`。
4. m27 的 `state()` 会 `JSON.stringify(STATE)` ⇒ **可变引擎引用（assetLoader/Entity 链）严禁挂 STATE**（循环引用会打崩面板/探针），用模块级变量。

---

## 4. 回归闸门（改完必跑，一次运行）

| 闸门 | 命令 | 判据 |
|:---|:---|:---|
| 前端类型红线 | `cd src/web-frontend && node ../../node_modules/typescript/bin/tsc -b --pretty false` | EXIT=0 |
| **闭环验收·全局唯一标准探针** | `node tests/probe.mjs 模型名...` | **2026-10-18 整合**：替代全部旧探针（已归档 `tests/_archive/`）。一次运行覆盖：网格 src 稳定性(G1/G2) + 机位比 r(萎缩/内部,r>8/r<0.35) + 像素裁剪(C3) + 时序/黑屏闸门(count@揭幕) + 缓存命中/双倍下载(C5) + LOD 紧凑化取证(C6)。`--list` 列模型、`--all` 全量、`--cache2` 验首慢次快。`npm run probe` 等效 |
| 网格懒加载 | `node tests/verify-grid-lazyload.mjs` | 首屏 24 → 滚动递增 → 文案含真实总数 → 无 console 错误 |
| LOD 四层/图案 | `node tests/verify-lod-pattern-switch.mjs` | GLSL 通道 + 海报交接 + 图案重播三判据 |
| LOD 真实性（A/B） | `NOGPU=1 node tests/verify-lod-fx-reality.mjs` | `wb=1` vs `wb=0`；`__wbOctreeFxGlsl()` 读到的 `p/dust/cmix` 必须是**调制值**（非 1/1/1） |

---

## 5. 审计铁律（2026-10-13 用户质疑后自审实证）

> **日志绿 ≠ 真生效。** 本规范列出的 4 处缺陷都曾"日志显示已验证"：
> ① m27 tick 不推 uniform（值停在首帧中性值，与无调制画面像素无差异）；② 早揭比例阈值死代码；③ WebGL2 下 `patched` 恒真导致分支走错；④ A/B 对照用错参数（`webgl=1` 对 LOD 无效、`wb=direct` 关不掉 m27）。
>
> 因此：**mods 改动必须做值级（`__wbOctreeFxGlsl()`）+ 像素级（PIL 亮度/覆盖率/彩度）验证，不许拿 console 日志当结论**；无法像素验证的场景（如 headless 下 WebGL2 回落渲染残缺，覆盖率仅 6% vs 非 LOD 77%）必须显式标注"待真机确认"，不得含糊过关。

---

## 6. 镜头单一真源与 src 稳定性契约（2026-10-17 新增）

> **背景**：「模型萎缩成一团 / 海报退出后整卡黑屏」在 2026-10-13~10-17 间三次回归，
> 根因全部同型——**把 `computeFrameCamera`（读 SOG means.min/max）算出的 bbox 兜底相机当机位消费**。
> means.min/max 被飞点撑爆（艺术展 halfLen **124** vs 密集 **16.5**，7.5 倍）⇒ 相机被推到 d≈268
> ⇒ 模型缩成远处小簇。而引擎 `m10-renderer:345` 早已把飞点抑制后的紧凑盒写进 `sceneBound`，
> **URL 无 `?camera=` 时引擎自动取景就用它（实测艺术展 d≈24.86，模型填满画面）**。
> ⇒ bbox 兜底相机从未有必要存在，三次回归全是它。
>
> **★ 2026-10-19 m10 紧凑化算法升级（两级稳健，用户实锤青岛菩提寺雪景）**：
> 旧 `tightSceneBoundFromCenters` 用 p0.1%/p99.9% 分位，对**飞点占比 >2%** 的模型失效
> （雪景实测 306 万点：q0.1% 盒=30400m / q1%=3682m / q2%=1167m / q5%=464m，sceneBound 仍 33.5km
> ⇒ 无 camera 路径框到 33 公里外）。升级为两级：①逐轴 [2%,98%] 分位求密集中心 c0（m25 同款数学）；
> ②点到 c0 距离 **p70×1.15 = 稳健半径**（均匀分布 CDF≈(d/R)³ ⇒ p70×1.15≈1.0R ⇒ legit 场景
> 必不触发 <70% 采纳守卫、官方行为不变；飞点撑爆型大幅收缩）。实测：雪景 **33537→1468**（采纳），
> 艺术展 124→16.7（与历史标定一致，无回归）。跳过路径必须留日志（防取证盲区）。
> 取证脚本：`tests/_diag_bound.mjs`（分位盒数据 + [wb:fit] 日志）。
>
> **★ 2026-10-19 相机链第五修：`saneSavedCam` 废弃 fb 依赖检查（用户实锤「好几个模型镜头不是保存海报的镜头」）**：
> 全库盘点 213 模型 198 个有 camera_params（15 个无=多为 spz/glb 静态模型）——**取 DB 保存镜头是默认链路**。
> 但自洽校验的参照系 `fb`（computeFrameCamera=meta means.mins/maxs log 展开 bbox）对真 SOG 被飞点撑爆：
> 铜马首像实测 halfLen=**440m**/target 偏内容 172m ⇒ ratio=5.7>5 拒 + 朝向 dot=−115≤0 拒 ⇒
> DB 好镜头（d=30.4）被误杀 ⇒ 自动取景 d=108 ≠ 海报视角。**参照系烂则检查必歪**（stale_camera 记忆
> 「静态 min/max 无法判定」的镜像）。修法=只留结构检查（|pitch|≤75°+数值自洽），fb 三项废弃；
> 误杀=批量伤害（每个误杀模型每次打开都错），陈旧镜头=个别数据（用户重存即修，2026-10-17 后保存链路
> 已不写坏机位）。实测：铜马首像 C2 d=**30.417=保存值精确吻合**。
> **引擎侧验证**（`tests/_diag_cam.mjs` 相机轨迹取证）：初始 auto-fit(d=14.43) → 加载完
> restoreCameraState(d=3.55 稳定) → 图案切换不动相机；probe 偶发 C2=auto-fit 值=restore 完成前的
> 采样竞态伪像（重跑即消失），勿当回归。probe 同轮修两处：模型名含引号致 mkdir 崩溃（目录名消毒）、
> 网格滚动只滚 body 不滚 `.app-main`（深页模型永远「找不到卡片」）。

### 6.1 三条铁律

| # | 铁律 | 违反后果 |
|:---|:---|:---|
| 1 | **禁止把 bbox 兜底相机当机位**。`computeFrameCamera` 的返回值在 showcase/stream 代码里只允许作 `saneSavedCam` 的**参照系**（fbDist），绝不是 `?camera=` / cameraHint / 代理 pose 的值。无可用保存镜头 ⇒ **一律不传 `?camera=`** ⇒ 引擎 sceneBound 自动取景。 | 萎缩一团（d=268）/ 黑卡 |
| 2 | **镜头决策必须单一真源**：iframeSrc 的 `?camera=`、四层颗粒 overlay 的 `cameraHint`、IframeCameraProxy 的初始 pose **三处必须消费同一个 `savedCam`**（= DB 保存镜头经 短键别名归一 + 自洽校验）。缺失/不通过 ⇒ 三处一致为 null。 | 粒子预览与引擎机位分叉 ⇒ 海报揭幕/代理接管瞬间**整块跳变**（"海报退出没有无缝衔接模型渲染"） |
| 3 | **卡片 iframe 的 src 一经挂载禁止中途变化**。任何会迟到的异步值（meta.json 兜底相机、viewerBase 慢解析）都不得进入 src 依赖；相机决策只允许依赖随模型数据一次性到位的字段（`model.camera`）。 | src 变化 ⇒ iframe 重载 ⇒ `viewerReady` 只在首次激活重置 ⇒ **海报层不回盖 ⇒ 重载期整卡纯黑** |

### 6.2 savedCam 决策口径（ShowcasePage 组件级单一真源）

```
savedCam = camParamsValid ? aliasShortKeys(parse(camera_params)) : null
         ∩ saneSavedCam(候选, fallbackCamera 参照)
判定：① ratio=|p−center|/d ∈ [0.15,5]（p 与 d 自洽，防"室内机位+d=121"历史漂移产物）
     ② d < fbDist×8 ⇒ 弃（缩成点）  ③ d > fbDist×0.15 ⇒ 弃（深入模型内部只见碎片）
fb=null ⇒ 放行（trust-until-disproven，翻案发生在海报揭幕前，用户不可见）
```

### 6.3 消费点清单（改动时逐点核对，漏一处即回归）

| 消费点 | 位置 | 契约 |
|:---|:---|:---|
| 弹窗 iframe src | `ShowcasePage` ModelPreviewModal `iframeSrc` | 只透传 `savedCam`（原生 angles 格式原样 / target 格式转 angles，**禁 orbit↔target 二次换算**——两种欧拉约定 round-trip 会漂移） |
| 四层颗粒 overlay | 同组件 `cameraHint` | `savedCam`；null ⇒ overlay 用预览数据自动取景（同为紧凑口径） |
| 相机代理初始 pose | 同组件 IframeCameraProxy | `savedCam`；null ⇒ enable 不执行 ⇒ 事件落引擎原生链路 |
| 网格卡片 src | 同组件 SogLabView `adaptedCamera` | 只依赖 `model.camera`；**无 fallbackCamera**（2026-10-17 已删） |
| 首页/流式卡片 src | `StreamModelCard.buildViewerSrc` | 仅 `isCameraParamsUsable(cameraParams)` 通过才传 `?camera=` |
| 保存写库 | 同组件保存 handler | **信任引擎回传机位**（pendingCameraRef）；引擎未回传 ⇒ 只存缩略图不写机位（下次自动取景正确）。**禁止写 bbox 兜底机位入库**（会把 bug 持久化） |

### 6.4 已知边界（非缺陷，记录在案）

- **stale 保存镜头在网格卡片**：`saneSavedCam` 需要 fbDist 参照（异步），网格 src 稳定性铁律（铁律 3）与之冲突 ⇒ 网格目前对保存镜头只做形状透传。存了坏镜头的模型网格卡会显示坏视角；**修复路径 = 打开弹窗（自动取景正确）→ 手动保存镜头**（覆盖 DB）。批量清洗属数据面工作，另立任务。
- headless（`--enable-unsafe-webgpu`）下 m25-fit 密集盒算得出但 120s 超时不应用，故探针断言以「URL 无 camera= + sceneBound 数值」为准，**帧级画面必须真机确认**。

---

### 6.1 ★ POINTS 微尘层契约（`m31-wb-points.js`，2026-10-19）

> **这是「微尘颗粒均匀点云 → 逐渐写实」的根治方案**（2026-09-30 裁决的落地形态）：
> **引擎 iframe 内建 PlayCanvas POINTS 网格**，禁止父页第二渲染器/Spark overlay。

| 契约项 | 口径 |
|:--|:--|
| **职责边界** | 只决定「**已显形的点长什么样**」（屏幕恒定硬点 + 圆盘 mask + 均匀生长 + 交叉淡化）；图案系统（m22/m23/m28）决定「**哪些点先显形**」。**两层正交、互不覆盖** ⇒ 改本层**不动 m23 一行** |
| **数据源** | `window.__wbCenters`（**m10 在模型加载 .then 里暴露** = 唯一可靠出口）。⚠️ m31 自己找 `getApplication()` **拿不到**（iframe 内 app 不可达，[wb:path] 已实证）⇒ 不要在 m31 里另找 app |
| **点径** | **屏幕空间双钳制** `uMinPtPx=1.3` / `uMaxPtPx=2.5`（demo 同值），距离无关恒定 ⇒ 远近颗粒一致、远处不掉亚像素灰雾 |
| **生长** | Fisher–Yates **固定种子**洗牌索引 + 逐帧推进索引数（`primitive.count`），顶点一次性上传、每帧 O(1) |
| **颜色（一期）** | `DUST_COLOR_LINEAR=[0.290,0.302,0.325]`（= `0x4a4d53` 的 **sRGB 归一值**）+ `DUST_OPACITY=0.5`。**禁抄 demo 的线性值 `[0.0685,…]`**——见下方「★ 色彩空间铁律」；彩色（每点真实色）二期 |
| **★ 色彩空间铁律（2026-10-20 实证）** | demo（three.js，输出走 sRGB 编码）与引擎（PlayCanvas 直出线性）**色彩空间不同，数值不可跨管线直抄**。三次实测（狮子山 L2dust，同公式裁 canvas meanLuma）：`[0.45]×α1` ⇒ **72.6**（白霜）｜ `[0.0685]×α0.5`（抄 demo 线性值）⇒ **6.6**（近乎全黑）｜ `[0.290]×α0.5`（抄 demo sRGB 值）⇒ **39.7**，demo 侧真值 **34.5**（误差 15%）。调色必须走「demo 实跑取真值 → 引擎实测反校准」，不得推算 |
| **★ 停画闸（2026-10-20 P0-13）** | 本层 `depthWrite=true` ⇒ **alpha=0 的片元照样写深度**，会变成「隐形遮挡板」挡住已接管的 splat（实测 L4 litRatio 0.9999→0.8676）。⇒ `alpha≤0.001` 时必须 `prim.count=0`（不提交绘制），不能只靠透明 |
| **★ 薄膜期点数下限（2026-10-20 P0-14）** | 本层 `ratio = max(水位, DUST_MIN_RATIO=0.093)`。依据：m15 的 `SKEL_MAX=5万` 对 300 万点模型只占 **1.67%** ⇒ L1 `meanLuma 5.1`（demo 同模型薄膜帧 **34.5**、`drawnPts 280,395`=9.3%）。取 9.3% 后 → `revealed 279,000`、L1 `meanLuma 18.7`/覆盖率 30%。**只改本层，不动 m15 的 SKEL_MAX**（那是全模型共用观感） |
| **★ 运维调参（2026-10-20 P0-17）** | `tune()` 必须把 `maxPx/minPx/gain` **写回材质**（`setParameter`）；旧实现只改内部 `TUNING` ⇒ **死 API**（调了无声无息）。`rate`/`edgeLead` 已删除（从未被任何代码消费，属假参数） |
| **★ 交接段淡出曲线（2026-10-20 P0-18）** | `alpha = (1-e)^2`（**平方**，非线性）。线性时本层在整个 15% 交接窗保持 ~50% 不透明 ⇒ 与 splat 双层软化叠影，L2 中段 grain **0.153**；平方后前段快速退到 25%/9%，grain **0.472**（demo 对应帧 0.432）。L1/L2 早期 e=0 ⇒ 观感零变化 |
| **★ 点径标定（2026-10-20，`--dotsweep` 单次运行扫三点）** | `maxPx` 1.3 / 1.9 / 2.5 ⇒ 裁 canvas meanLuma **19.1 / 23.6 / 39.4**，demo 真值 **34.5** ⇒ **保持 2.5**（现值最接近，改小只会更暗），结论是"验证后不改"而非"未验"。 |
| **★ LOD 路线数据源（2026-10-20 实测更正）** | octree 路线**没有** CPU centers：`_diag_bound 叁月陶艺` 取证 `resKeys=['aabb','centersVersion']`、**`centers=null`**（非 LOD 才有 `_centers`）；`__wbCenters` 也只在 m10 的非 LOD 分支写。⇒ 本层 `no-centers(giveup)`、fail-soft 停用，**不是「双时间轴竞争」**。要支持需二期从 m27 octree 瓦片节点取（§7.3 E3），且叁月陶艺实测 **1897 万点 = VB 304MB**，**已超 §5.3 性能预算（≤3.5M）** ⇒ 必须先定分块/LOD 增量方案 |
| **★★ 独立质量审查修复（2026-10-20，web3d-quality-reviewer，2 P0 + 6 P1）** | ① **P0-1 `setData` 静默失败假绿**：`count=numSplats` 可能 ≠ centers 实际长度（padding），`VertexBuffer.setData` 要求 byteLength 严格相等（vendor:5629）⇒ 静默失败 = 全 0 顶点原点鬼影但日志 ✅ ⇒ 修：`raw.subarray(0, count*3)` 裁剪 + `vb.storage` 必验。② **P0-2 让位闸陈旧值黑屏**：m14 的 sync 有 `phase!=='off'` 闸而让位闸没有 ⇒ sync 停摆后陈旧 `revealed>0` 令 splat 永久隐藏 ⇒ 修：`_lastSyncAt` 新鲜度闸（>500ms 即让位）。③ **P1-1** centers 等待改 30s 墙钟（原 240 帧在低帧率下必过早 giveup）。④ **P1-2 dead 层复活**：换模型检测提为 `_lastHost` 跟踪（不依赖 ready）——实测「先拦下再切回」**13ms 复活**（旧代码永久不接管）。⑤ **P1-3 洗牌 LCG 溢出**：旧乘积 ≈2^61 超双精度 ⇒ 前段点过密 1.8×，换 MINSTD `(seed*48271)%2147483647`。⑥ **P1-5** m27 诊断改「连续空闲 15s」判据（旧 `_diagIdle+8s` 组合会误停慢启动 LOD）；硬顶 30s→45s。⑦ **P1-6** disposeLayer 补 `vb/count/reason` 复位 + `entity.destroy()`。⑧ **P2-1** `state()` 增 `dead/tries/host/vramMB` 排障字段；**P2-2** m19 复检结果回写 `__wbDiag`（否则假红挪进状态对象）；**P2-3/4/5** 过期注释更正 + catch 补 `mat.destroy` + `no-skelScale` 留痕 |
| **★ 暗帧指标失效（2026-10-20 已修）** | `verify-dust-quality --img=` 新增「全图均亮（固定公式）」列 + `⚠ 低信号帧` 标注（判据 `cov<2%` 或 `全图均亮<12`）。反例实测：暗帧输出 `sat 80.2 / 彩 53%`（全是橙色按钮与蓝色标题栏），`cov 0.9%` ⇒ 该行的 sat/彩%/均亮 **一律不可信**，暗帧只看「裁 canvas 同公式 meanLuma」 |
| **★ 彩色颗粒（2026-10-20 二次更正：demo 有依据，前次结论是假阴性）** | ① demo 定稿三层本就含**彩色填充**：`pointCloudSkeleton.ts:713-716`「L1 白色薄膜 → **L2 彩色颗粒填充（顺序通道把点改写成真实色）**」；**用户提供的 demo Butterfly 截图实锤彩色颗粒存在**。② 前次"无 demo 依据"结论的取证错误：用**夜景狮子山**跑 demo 得 `彩 0%`——是模型低饱和的**假阴性**，不是 demo 无彩色能力。③ 数据侧事实不变：引擎 `gsplatData.sh0` 是 GPU 纹理（`1736×1732 RGBA8`），CPU 无平坦数组；sh0 LUT 公式 `0.5 + SH_C0·codebook[px]`。④ 实现路径：A) shader 直采 sh0 纹理（~40 行，零拷贝）；B) CPU 解码 sh0.webp + vertex color（~90 行）。⇒ **彩色二期恢复为「有 demo 依据」**，等决策后做 |
| **★★ 彩色颗粒已实现（2026-10-20 选项 B，shader 直采 sh0+codebook）** | 复用引擎权威解码（`vendor:63821-63833`）：v2 `rgb = lutSh0(c.rgb*255 各自查 sogCodebook(b,0).g)` ⇒ `0.5 + rgb*SH_C0`（**三通道各自查表 = 真彩色**；demo 的"三通道同表"是灰度简化）；布局 `uv=(idx%W, idx/W)`（vendor:63056）。实现：① m10 `__wbCenters` 补透传 `gsplatData`；② m31 顶点改 **interleaved**（position3+aIndex1 = 16B/点，洗牌在重排时完成，aIndex=原始索引），**删 IndexBuffer** 改非索引 draw（总显存不变）；③ FS 按 `#define colorMode` 拼接（灰白版零 sampler）。实测狮子山 L2dust：暖黄地面/绿植/灰白建筑与场景内容**空间一致** ⇒ 解码与布局正确；sat 9.9→13.5（夜景低饱和属模型特性，彩色模型如 Butterfly 会显著）；L4 逐位不变 ✓。`state().colorMode` 取证（0 灰白/1 V2/2 V1） |
| **★ 点径对齐 demo + 放量（2026-10-20）** | ① `maxPx 2.5 → **1.3**`（demo 蝴蝶帧同比例），安全域下限 1.5→1.0；实测 L2dust：meanLuma 23.0、grain **0.508**（demo 0.32）、非黑均亮 65.2（demo 48.7）⇒ 更细更疏。② **`MODE` 缺省 0→1（放量）**，逃生口 `?wbpts=0`。⚠ ③ **真凶教训（`isFinite(null)===true`）**：JS 的 `isFinite` 对 null/''/[] **隐式转 0 ⇒ 恒 true** ⇒ 「缺省开启」守卫 `!isFinite(v)` 对 null 永不触发 ⇒ MODE 恒 0——用户多轮反馈「画面没变化」的直接原因（三步埋点实锤 `step4 final=null`）。**判空/判数一律用 `Number.isFinite`，禁用全局 `isFinite`** |
| **★★ 颗粒观感定稿基准（2026-10-20 用户认可，截图定稿）** | 用户实测认可的标准颗粒 = **1.3px 屏幕恒定彩色细颗粒**（sh0 真色）、薄膜显形 **9.3%**（300 万点 ≈27.9 万）、暗隙分明、`grain≥0.5`（verify 口径；demo 蝴蝶参照 0.32）、单点非黑均亮 60~70。**此为定稿基准**，后续任何调参不得低于该颗粒感；参数回退需用户确认 |
| **★ 彩色颗粒（2026-10-20 已实现）** | 复用引擎权威解码（`vendor:63821-63833`）：v2 `rgb = lutSh0(c.rgb×255 各自查 sogCodebook(b,0).g)` ⇒ `0.5+rgb×SH_C0`（三通道各自查表=真彩色）；布局 `uv=(idx%W, idx/W)`。顶点改 **interleaved**（pos3+aIndex1=16B/点，洗牌在重排时完成），删 IndexBuffer 改非索引 draw（总显存不变）。实测狮子山 L2dust：暖黄地面/绿植/灰白建筑与场景内容空间一致；`colorMode` 0/1/2 取证；L4 逐位不变 |
| **★★ 分层语义定稿（2026-10-21 用户复述，代码按此实现）** | **L1 = 微尘颗粒轮廓（灰白）→ L2 = 色彩逐渐填充 → L3 = 继续填充 → L4 = 完善**；四层都必须由「微尘颗粒」呈现、有层次感与观赏价值，且**全部按所选图案**生长。实现三件套：① 颗粒色 = `mix(真色亮度灰度, 真色, uColorMix)`，`uColorMix` 由 m15 `colorMix` **归一化 `(cm-0.35)/0.65`** 驱动（起点 0.35 是 DUST_COLOR_TINT，不归一会让 L1 一开始就带三成彩）；② 生长序 = m22 `__wbOrderTexRanks`（`rank[splatId]=第几个显形`，m22 已强制双射）**取逆排列** `order[rank[i]]=i` ⇒ O(n) 精确图案序；无 rank 才回落固定种子洗牌（`state().orderSrc` 取证 pattern/random）；③ 图案切换：m22 重建产生**新 rank 数组引用** ⇒ m31 `reorderLayer()` 重排顶点序（VB `setData` 复用，不重建资源），配合 m24 的 L1 重播 ⇒ 新图案从 L1 重新长 |
| **★★ 全域渐密混合序（2026-10-21，用户 demo 猫图定稿：写实是"逐渐填充出来的"，禁止区域黑块）** | 病灶（菩萨像截图实锤）：纯图案序把填充切成**区域先后**——中途身体已填、头全黑，被读成"黑化再切换写实"。修法：`key = 0.65·rankNorm + 0.35·randNorm`，**计数排序**（O(n)，1024 桶）⇒ 宏观跟随图案（图案区先密先完成）、微观全域铺开（每区域从第一帧起就有颗粒）。实测菩萨像：中途帧全身均匀颗粒（对照图 `彩绘泥塑菩萨像-L2mid.png`），L1 覆盖 0.93%→2%。`orderSrc='pattern-mixed'` 取证 |
| **★★ 切图案不换序的真根因（2026-10-21 已修，用户实测「每个图案都一样」）** | `m22.__wbOrderTexRebuild()` 生成新 rank 后**只上传纹理、不更新 `window.__wbOrderTexRanks`、也不走混合** ⇒ ① m31 检测不到引用变化 ⇒ 从不重排（图案观感全一样）；② 更危险：颗粒层（旧混合序）与纹理（新纯图案序）**不同源** ⇒ 凝结互补错位 ⇒ **黑洞**。修法：抽 `mixRank()` 共用函数，**attach（首建）与 rebuild（切图案）两条路径都必须混合 + 写回导出**。★ 取证口径（`--patterncheck=ring,radial`）：① rank 签名 `[0],[123],[4567]` 随图案变化（ring 2452638… / radial 2530681…）；② `state().orderRev` 1→2（颗粒层确实重排）；③ 同水位（reveal≈0.35）两图案像素差异 **8.4%** ✅（阈值 3%）。★ 有效图案键：`__wbStrategiesList()`（`random/sequential/radial/block/ring/disc/wedge/noise/shape:heart/shape:star/spiral/pinwheel/hilbert/gyroid/helix/torus/shell/wave/mobius`），**`shape:ring` 不存在**（正确写法是 `ring`） |
| **★★ 凝结式交接（2026-10-21 终稿，用户 demo 猫 6 帧定稿）** | demo 帧 3→5 实锤机制：**写实是分区"凝"出来的**——头先凝成真高斯、身体仍是颗粒，凝结前沿沿图案序推进，全程无整体变暗、无切换感。实现三件套：① **混合序下沉 m22**（`key=0.65·rank+0.35·rand` 计数排序）⇒ splat 的 `uWbOrder` 纹理与颗粒层**同一份序**（凝结互补不出黑洞的前提）；② 颗粒层不淡出（alpha 恒 1），改画**未凝结尾段**：`prim.base = e·count`（e = m15 交接进度，skelScale 反解 revealEase(skp)，单一真源）；③ `overrideRevealK` 返回 `base·e`（揭示前 e 段），e≥0.999 放行原值。⇒ 任意时刻「splat 前 e 段 ∪ 颗粒尾段 = 全模型」。实测狮子山：L2 均亮 **34.7**（demo 真值 34.5）；L2/L3 中段 94.6 = 部分写实+部分颗粒（demo 帧 3-5 形态）；L4 逐位不变；`--xfcheck` 证实 splatRevealK≈xf 且颗粒满亮度。⚠ 判黑屏看 `ptsAlphaOut`/`xf`，不看绝对亮度（固有色暗模型如菩萨 L4 luma=10 会误报 luma 判据） |
| **★★ 交接黑屏修复（2026-10-21，用户真机实锤「写实前变暗黑屏再突然切最终形态」）** | 病灶：旧 `alpha=(1-e)²` 在 e≈0.47 已只剩 0.28、e≈0.84 剩 0.025，而让位闸同期把 splat `uRevealK` **恒定钉 0** ⇒ **两边都不画 = 黑屏**；e→1 停画后 splat 瞬间回满 = 突然切形态。修法：交接窗 e∈[0.55,0.95] 用 smoothstep 推 `xfade`，**本层 alpha=1-xfade、splat revealK=base·xfade**（`m14` 调用 `overrideRevealK(stats.revealK)` 必须传参）⇒ 互补交叉、可见内容不断档。实测（`--xfcheck`，页内 iframe 上下文高频轮询）：55 条中段样本 **无一**把 splat 钉 0（`xf 0.012→0.541` vs `revealK 0.011→0.517`）✅；L4 仍 `0.9999/152.3/0.091` 逐位不变 |
| **★★ 图案切换重演 L1→L4（2026-10-20 用户定稿，第三次反转）** | 历史三次反转：10-05 跳过 L1（当时=灰白空窗）→ 10-06 取 max 消虚晃 → **20 日反转=从 L1 重演**（现在 L1=1.3px 彩色细颗粒，重演有观赏价值）。实现：`m24:1070` `fillFrom=0.93→0`、`fillMs=900→0`（不压缩，保完整观赏时长，auto 档 L1 恒 3s）；m15 `replay({fillFrom:0})` 走 L1 头起播（phase='L1'、`_released=true` 防拉回）；m31 自动跟随（revealed 回 9.3% 彩色微尘重现）。逃生口 `?wbfillfrom=`/`?wbfill=` 不变。**probe 口径同步反转**：`switchRestartL1` 从失败项改为信息项（仅 `switchFlash` 写实冻结闪现仍为问题项） |
| **★ 灰度护栏·点数上限（2026-10-20）** | `MAX_POINTS = 4,000,000`（每点 12B position + 4B index = 16B ⇒ 64MB）。超限**不建层**（`reason='too-large'`、fail-soft 回退四刀）。实测：贵州路 500 万 ⇒ 拦下；狮子山 300 万 ⇒ 48MB 正常建。叁月陶艺等 LOD 模型 1897 万点根本不在讨论范围（304MB） |
| **★ 洗牌均匀性行为验证（2026-10-20，MINSTD 修复后）** | 对 300 万点取**前 10%**（=L1 显形量）在原始序 10 等分区间的分布：旧 LCG `[56.1k 40.4k 30.1k 27.1k 25.5k 24.5k 24.2k 23.9k 24.1k 24.1k]`（max/min=**2.35**，SPZ/SOG 文件序带空间块结构 ⇒ 直接转成可见结块）；MINSTD `[30.1k 30.1k 30.1k 29.9k 29.8k 29.9k 30.0k 30.2k 30.0k 29.9k]`（max/min=**1.01**）⇒ 修复有效。另：换模型重建实测 **13ms** 内 `revealed=279000` ⇒ 构建无感知卡顿（真机以「构建 XXms」日志行为准） |
| **★ 构建耗时取证（2026-10-20）** | 构建（VB 上传 + 300 万次 Fisher-Yates）在**主线程**执行，日志打印 `构建 XXms`，>200ms 标 ⚠。灰度前必须确认真机不卡（优化方向：XOR-shift 洗牌 / 分片构建） |
| **★ dispose 的真实影响（2026-10-20 更正）** | 换模型时**弹窗 iframe 整体重载**（src 带新的 `content=`）⇒ 模块环境重置、显存随窗口回收。实测日志中**没有**出现 `🔁 检测到换模型`，说明重建走的是 iframe 重载路径。⇒ `disposeLayer()` 属**防御性**（覆盖"同一 iframe 内换模型"的罕见路径 + 清理 `window.__wbCenters` 常驻 36MB），**不是**关键崩溃修复 |
| **交接** | α = 1 − ease(skelScale 0.05→1)，与尺寸/alpha **同窗**交还 ⇒ 无跳变 |
| **让位闸** | 接管期 m14 推 `uRevealK=0`（splat 全隐藏）防双层叠影；未接管 ⇒ null（零回归） |
| **总开关** | **缺省关闭**（安全默认、上线零回归）；`?wbpts=1` 或 sessionStorage `__wbPointsOn` 启用 |
| **终态红线** | L4 后必须 `dispose()` 释放索引/顶点显存（并清 `window.__wbCenters` 引用） |
| **★ 平台边界** | `gl_PointSize` 是 **WebGL 专有**，WebGPU(WGSL) 无点原语 ⇒ 本层只在 GLSL/quad 路线生效，WebGPU 路线自动 fail-soft 停用（由 m27 现有 WGSL 尘埃通道负责） |
| **★ 材质范式** | 必须 `new ShaderMaterial() + shaderDesc.vertexGLSL/fragmentGLSL`（m09-pick.js:1764 范式，引擎负责规范化）；**裸 `new Shader()+new Material()` 会崩渲染循环**（`ForwardRenderer.renderForwardInternal` TypeError） |
| **★ 构建单次化** | 未 ready 时**只构建一次**（失败置 dead）；每帧重试会 36MB×帧 泄漏（2.1GB/s）⇒ context lost。**但「时机未到 ≠ 失败」**：`centers` 由 m10 在 fit 之后才暴露，`readSources()` 为空只计次不判死（2026-10-20 实测首帧 `ph.count=0`） |
| **★ 入参口径（2026-10-20）** | `m15.revealK` 与 `m27.progress` **都是 0~1 比例**，点数 = `ratio × 顶点数`。当点数用 ⇒ L1 退化成 0 点（`min(count,0.0167)`）或全量点墙（fallback `progress=1`） |
| **★ 让位闸前提（2026-10-20）** | `overrideRevealK()` 除 `active()` 外**必须 `revealed > 0`**（本层真的画出了点）。实测反例：0 点 + splat 被隐藏 ⇒ L1 帧 `luma=2` 近乎纯黑 |
| **★ 材质契约（2026-10-20）** | `shaderDesc` 必须带 `attributes: { vertex_position: SEMANTIC_POSITION }`（范式 m09-pick.js:1809），VS 必须 `matrix_viewProjection * matrix_model * vec4(pos,1)`。缺 attributes ⇒ attribute 恒 0 全挤原点；缺 matrix_model ⇒ 丢实体变换（翻转/缩放） |
| **★ primitive 单一真源** | 构建时保存 `prim` 引用、逐帧写它的 `count`；**禁按 `RENDERSTYLE_POINTS` 槽位号回读**——引擎只在 `prepareRenderState(RENDERSTYLE_POINTS)` 才创建 `primitive[2]`（vendor-engine:18618），未调用则 `[2]` 恒 undefined ⇒ 生长永不推进（实测 built=true/count=300万/revealed=0 假绿） |
| **验收** | `tests/probe.mjs` 双路线全链 + `tests/_diag_dust.mjs --pts`（`revealed` 必须随水位推进到 `skelK`→全量）+ `verify-dust-quality.mjs --img=` 同口径量化（**L4 逐位不变**）+ `_diag_cam` 相机不漂移 + `tsc -b` 零红线。2026-10-20 实测（狮子山）：L1 `revealed=50000`（=skelK）、L2dust grain **0.19→0.251**、L4 lit 0.9999/luma 147.7（基线 152.3）|
| **取证脚本** | `tests/_diag_bound.mjs`（sceneBound 分位诊断）、`_diag_cam.mjs`（相机轨迹）、`_diag_dust.mjs --pts`（开启层后采样） |

**取 demo 真值的正确姿势（2026-10-20 实跑，可复现）**：

```bash
cd src/web-frontend
node scripts/verify-dust-quality.mjs --url="http://127.0.0.1:5173/static-models/converted/<URL编码模型目录>/meta.json"
```

⚠️ 两个**已踩过的假参照陷阱**（都会产出"看着很专业、其实无效"的数据）：

1. **必须绝对 URL**：填 `/static-models/...` 会被 demo 页按 `<base>` 解析成
   `file:///D:/Program Files/Git/static-models/...` ⇒ 静默加载失败，脚本照样输出
   「L2-dust / L2-settled / L3-colored / final **四帧指标完全相同**」的无效帧。
   **判真判据**：日志出现 `[FIT] 起点取景（meta 包围盒）` + `kind: sog` + `console 无 error`。
2. **`sat / 彩% / 均亮` 会被 UI 污染**：三者用自适应背景阈值，点云过暗时整屏被判为背景，
   只剩顶部标题栏与橙色/蓝色按钮 ⇒ 出现「sat 72 / 彩 47%」这种明显不可能的数字。
   ⇒ 暗帧必须改用**同公式裁 canvas 的 meanLuma** 交叉验证，不能只看 verify 的汇总。

**⚠ 已记录的三次回归教训（勿重犯）**：

1. **「激活但未正确渲染」⇒ 全屏黑**：让位闸会把 splat 层整层隐藏，若本层没画出内容，
   画面比原观感更糟 ⇒ 因此**默认关闭**，且必须先做隔离验证（是否真出画 + 帧耗时预算）再灰度。
2. **60fps 下 2.1GB/s 显存泄漏**：`sync` 里「未 ready 就每帧 build」，且 `new VertexBuffer`
   成功后才抛错 ⇒ 已分配的 36MB VRAM 无人持有、无人 destroy ⇒ context lost ⇒ 全屏黑。
   ★ 修法：构建**只尝试一次**（失败置 dead 位），且分配成功后的一切异常都要自己 destroy。
3. **★「黑屏」真因闸门：揭幕必须等到「画上真的有颗粒」（2026-10-20 修复）**：
   · 旧揭幕闸门只要求 `count>0 + contentFrame`，**没要求当前帧已显形点数 > 0** ⇒
     L1 起点水位尚未推进（revealK=0）时海报就淡出 = **揭开一片什么都没画的画布 = 纯黑窗口**。
   · 修法：再要求 `window.__wbPhase.revealK > 0`（**它在渲染帧里写** ⇒ 同时证明「至少渲染了一帧」
     +「水位已推进」）。
   · ⚠️ 选型坑：`m15.state().skelK` **不能**当已显形点数 —— 它只是 L1 水位常量（count×skelRatio
     封顶 5 万），L2/L4 不再重算 ⇒ 等价于 count>0。
   · 死锁防护：字段缺失（四层未安装/旧引擎）**不阻断**，交 settle 兜底与 25s 硬顶（已有下载活跃顺延）。
   · 实测：狮子山海报撤除由 ~16s 推迟到 20.3s（等到了真颗粒），LOD 走独立 coarseReady 通道不受影响。
4. **★「逻辑态假绿」+ 「一处抛、全处停」（2026-10-19 实测，最高危）**：
   · 现象：m31 内 `_layer`/`shuffledIndices` 未声明（`node --check` **只验语法，验不出未定义引用**），
     `active()` 每帧抛 ReferenceError ⇒ 被 m14 `pushUniform` 的整体 try 吞掉 ⇒
     **该帧其余 11 个 uniform 全部停推** ⇒ uWbDust=0（高斯永久钉在微尘尺寸）/uWbColorMix=0（永久灰白）
     ⇒ 画面永久灰暗微尘态，永远到不了 L4。
   · **而 `tests/probe.mjs` 报「观赏✅全绿」** —— 因为 P1~P4 是**逻辑态/JSDOM 判据，不看像素**。
     ⇒ 铁律：**改 mods 后必须以 `tests/_diag_dust.mjs` 的像素指标（litRatio/meanLuma/grain）复验**，
     尤其 **L4 逐位基线（狮子山：lit 0.9999 / luma 152.3 / grain 0.091）**。
   · 结构性修法：**外部模块（m31）调用一律在 m14/m27 内独立 try 自吞**，
     绝不让第三方异常污染既有推值链（已在 m14 pushUniform 落地）。

---

## 6.5 L1–L4 分层设计契约（2026-10-21 定稿 · **改动本区块任何逻辑前必读**）

> 本节是「微尘颗粒 → 写实」这一整条观感链的**权威设计契约**。
> 之所以单列：该链路在 2026-10-20~21 被反复改动（至少 6 次），每次都是因为
> **后手改动破坏了前手的设计前提**（黑屏、图案失效、区域黑块）。此后任何优化：
> ① 先读本节；② 改完必须跑 §6.5.7 的验收命令；③ 同步更新本节与代码锚点注释。

### 6.5.1 四层定义（画面语义 · 谁在画 · 由谁驱动）

| 层 | 画面语义（用户定稿） | 由谁渲染 | 驱动量（单一真源） |
|:--|:--|:--|:--|
| **L1** | **微尘颗粒轮廓**：全模型铺开的灰白细颗粒（1.3px、暗隙分明），不是局部 | POINTS 层（m31）独占，splat 让位隐藏 | `__wbPhase.revealK`，并取 `max(revealK, DUST_MIN_RATIO=0.093)` |
| **L2** | **色彩逐渐填充**：颗粒全域渐密，色度随 colorMix 由灰白渐入真色 | POINTS 层（m31）独占 | `revealK` + `colorMix` 归一 `(cm-0.35)/0.65` |
| **L3** | **凝结波**：凝结前沿沿图案序推进——前沿之前已是真高斯，之后仍是亮颗粒 | **两层并存**：splat 画前 `e` 段 + POINTS 画未凝结尾段 | `e = (skelScale-0.05)/0.95` = m15 交接进度 `revealEase(skp)` |
| **L4** | **完善写实** | splat 独占（颗粒 0 颗） | `e→1` ⇒ 颗粒停画、放行原水位 |

**一句话**：颗粒一路填到满，写实是"从颗粒里凝出来的"，**全程不存在变暗、不存在换层跳变**。

### 6.5.2 三条数学不变量（破坏其中任何一条 ⇒ 黑屏/黑洞/假绿）

1. **并集不变量**：`splat 揭示的前 e 段 ∪ POINTS 的未凝结尾段 = 全模型`
   （实现：`overrideRevealK()` 返回 `base·e`；`prim.base = e·count`，`prim.count = count - base`）
   ——历史事故：旧口径用 `alpha=(1-e)²` 淡出 + splat 恒钉 0 ⇒ **两边都不画 = 黑屏**。
2. **同源不变量**：颗粒层的生长序 **必须**与 splat 的 `uWbOrder` 纹理序是**同一个排列**
   （实现：混合序在 m22 生成，attach 与 rebuild 两条路径都要 `mixRank()` 且写回 `__wbOrderTexRanks`）
   ——历史事故：rebuild 只换纹理不换导出 ⇒ 图案观感全一样，且未来会出**黑洞**。
3. **终态不变量**：`e=1 ⇒ POINTS prim.count=0 且 overrideRevealK 返回 null`
   ⇒ L4 逐位红线 `lit 0.9999 / luma 152.3 / grain 0.091`（狮子山基准）。

### 6.5.3 单一真源清单（**禁止第二时钟/第二水位**）

| 真源 | 提供 | 消费者 |
|:--|:--|:--|
| m15 `__wbPhase`（revealK / skelScale / colorMix / tone / phase） | 时间轴唯一权威 | m31（生长+凝结）、m14（uniform） |
| m22 `__wbOrderTexRanks` | 图案序（混合后，双射） | m31（顶点序）、m14（uWbOrder 纹理） |
| m10 `__wbCenters` | CPU 点坐标 + gsplatData（sh0/codebook） | m31（几何 + 彩色） |

### 6.5.4 禁止清单（每一条都对应一次真实事故）

| 禁止 | 事故 |
|:--|:--|
| 禁改 `vendor-engine.js` | 引擎不可控 |
| 禁在 m31 自建时钟/自算水位 | 双时间轴 ⇒ 点数忽多忽少 |
| 禁把 `__wbPhase.revealK`（0~1 比例）当点数用 | 全量点墙（L1 帧 lit 0.6454） |
| 禁只改 m22 的 attach、不改 rebuild（或反之） | 图案失效 + 凝结错位黑洞 |
| 禁全局 `isFinite`（用 `Number.isFinite`） | `isFinite(null)=true` ⇒ 缺省开启守卫永不生效 |
| 禁用 `window.__wbLodRoute` 判 LOD（全库 0 处赋值，死判据） | 误关 LOD 诊断 |
| 禁随意改 m15 `SKEL_HANDOVER_P`（0.85） | 交接窗口被改 ⇒ 节奏与凝结同时失控 |
| 禁改 mods 后不 bump `_cb` 与 `VIEWER_VERSION` | iframe 读旧文档，"改了等于没改" |

### 6.5.5 可调旋钮（改前看 §6.5.2 是否受影响）

| 旋钮 | 位置 | 语义 |
|:--|:--|:--|
| `maxPx / minPx / gain` | m31 `TUNING_DEFAULTS`（现场 `__wbPoints.tune({...})`） | 点径与亮度（现值 1.3px） |
| `DUST_MIN_RATIO=0.093` | m31 | L1 颗粒密度下限（demo 标定 9.3%） |
| `MAX_POINTS=4,000,000` | m31 | 显存护栏（超限 fail-soft 回退四刀） |
| `mixRank` 权重 `0.65/0.35` | m22 | 图案锐度 vs 全域铺开（调高=图案更锐、黑域风险回升） |
| **`SKEL_HANDOVER_P=0.60`（2026-10-21 用户定稿，原 0.85）** | m15 **与 m27 必须同值同改**（两处常量，否则 quad/LOD 观感分叉） | 交接窗起点：**填充后段 40%**。抽帧实测对比：0.85 ⇒ L3 凝结波仅 2.8s 一晃而过；**0.60 ⇒ L3 ≈5s**，前景先凝、颗粒向远处收拢，观赏余韵足（`film026.png`）。总时长与 L1 3s 不变（只挪尺寸交接时刻）。微调旋钮 `sessionStorage['__wbHandover']`（[0.3,0.95]，越界回 0.60） |

### 6.5.6 代码锚点（改这些位置前必须回读本节）

| 文件:位置 | 锚点内容 |
|:--|:--|
| `m31-wb-points.js` `syncFromPhase` | L1/L2 生长 + L3 凝结分段（`prim.base/count`）—— §6.5.2-1 |
| `m31-wb-points.js` `overrideRevealK(baseRk)` | 让位闸返回**凝结前沿**（不是恒定 0）—— §6.5.2-1 |
| `m31-wb-points.js` `orderedIndices / reorderLayer` | 取逆排列 + 图案切换重排 —— §6.5.2-2 |
| `m22-wb-ordertex.js` `mixRank()` | attach 与 rebuild **两条路径都必须调用并写回** —— §6.5.2-2 |
| `m14-wb-reveal.js` `pushUniform` | `overrideRevealK(stats.revealK)` **必须传参** —— §6.5.2-1 |
| `m15-wb-skeleton.js` `SKEL_HANDOVER_P` | 交接进度唯一真源（**与 m27 同值同改**）—— §6.5.5 |
| `m27-wb-octree-fx.js` `SKEL_HANDOVER_P` | LOD 路线同一条曲线，值必须与 m15 一致 —— §6.5.5 |
| `m24-fx-panel.js` 切图案 | `fillFrom=0`（从 L1 重演）、`fillMs=0`（不压缩） |

### 6.5.7 验收命令（改完必跑，一次运行）

```bash
node tests/_diag_dust.mjs 苏州狮子山广场公 45 --pts                 # 四点指标 + L4 逐位
node tests/_diag_dust.mjs 苏州狮子山广场公 40 --pts --xfcheck        # 交接窗：splat 是否被钉 0
node tests/_diag_dust.mjs 苏州狮子山广场公 45 --pts --patterncheck=ring,radial  # 图案差异 ≥3%
cd src/web-frontend && node ../../node_modules/typescript/bin/tsc -b --pretty false
node tests/probe.mjs 苏州狮子山广场公                                # 镜头/揭幕/缓存/观赏
```

判绿：L2 均亮 ≈34.5（demo 真值）、L4 `0.9999/152.3/0.091` 逐位不变、
`xfcheck` 中段「splat 被钉 0」= 0 条、`patterncheck` 差异 ≥3%、probe 四项 ✅。

## 6.6 闭环链路审查（2026-10-21 端到端复核 · 观赏性价值验收）

> 本节回答"从点开模型到写实、再到图案切换，整条链是否都真的接通、是否达到观赏价值"。
> 每一环都给出**代码位置 + 实测判据**，未接通的明确标注（避免后手误以为已做）。

### 6.6.1 主链路（quad / 非 LOD）——全环接通 ✅

| # | 环节 | 代码位置 | 实测判据 |
|:--|:--|:--|:--|
| 1 | 打开模型 → iframe 加载 mods | `ShowcasePage.tsx`（`VIEWER_VERSION` 决定文档版本） | 改 mods 不 bump ⇒ 读旧文档（本项目头号坑） |
| 2 | 取点坐标 + gsplatData | `m10-renderer.js` → `window.__wbCenters`（含 sh0/codebook） | `count=3000000`、`colorMode=1` |
| 3 | 四层时间轴（单一真源） | `m15` `__wbPhase`（revealK/skelScale/colorMix/tone） | 日志 `phase=L1→L4`、`revealK` 单调 |
| 4 | 颗粒层生长 | `m31 syncFromPhase`（`prim.count`） | L1 279,000 → L2 2,570,000 |
| 5 | 颗粒层显色 | `uColorMix` ← `colorMix` 归一 | L1 灰白 → L2 渐入真色 |
| 6 | 图案序（唯一生成处） | `m22 mixRank()`，**attach/rebuild 两条路径都调用并写回** | `orderSrc=pattern-mixed` |
| 7 | splat 让位/凝结 | `m14 pushUniform` → `overrideRevealK(stats.revealK)` | 交接中段 132 条样本、**0 条钉 0** |
| 8 | 写实→终态 | `m31 prim.base=e·count`；e≥0.999 放行 | L4 `0.9999/152.3/0.091` 逐位 |
| 9 | **图案切换** | `m24` → `__wbPattern.setStrategy` → `__wbPatternRebuild`（m22）→ `sk.replay({fillFrom:0})` → `m31 reorderLayer` | `orderRev` 1→2、同水位像素差异 **8.5%** |

### 6.6.2 实际观赏时序（auto 档，狮子山 300 万点）

```
L1 微尘轮廓 ~3s（灰白细颗粒、全域铺开、暗隙分明）
L2 彩色渐密  （颗粒 27.9万 → 满，随图案序渐密）
L3 凝结波 ≈5s（前沿沿图案序推进：已凝区写实、未凝区仍是亮颗粒，无变暗）
L4 写实     （逐位不变红线）
```
⇒ 每一层都有独立观赏价值：L1 看"轮廓浮现"、L2 看"细节长出来"、L3 看"凝结成真"、L4 看成品。

### 6.6.3 尚未接通 / 口径差异（**明确记录，勿当已做**）

| 项 | 现状 | 原因 |
|:--|:--|:--|
| LOD(octree) **m31 硬颗粒层** | ✅ **观感已达**（2026-10-21 路径 A 落地）：`m27` 向 `gsplatPS`（渲染片段，两路线共用）注入**尘埃期圆盘 discard**（`wbDustHard`，锚 `dot(gaussianUV,gaussianUV)`），把软高斯裁成硬圆 = m31 同质感，**零坐标依赖、零第二几何**。quad 不受影响（m27 不激活 ⇒ wbDustHard 恒 0）。详见 `LOD路线微尘颗粒闭环设计-v1.0.md` §6。m31 本体仍不对 LOD 启用（octree 无 CPU centers，增量 m31 即路径 B 留作后续） |
| LOD 图案切换语义 | 与 quad **不同（故意）** | quad = 从 L1 整段重演（`fillFrom=0`）；LOD = 水位续播（`m27` 观察窗 0.93/1.2s）；LOD 图案模式仅 0/1/2/3（random/sequential/radial/block，受 octree 瓦片局部序限制） |
| 彩色二期覆盖率闭环 | 未做 | demo `calibrateFilmCoverage` 二期项 |

> **★ LOD 闭环现状（2026-10-21 分析定稿）**：LOD 路线**时间轴（L1 微尘→L2 填充→L3 凝结→L4 写实）+
> 图案门控（wbFxMode）+ 灰→彩渐变（COLOR_WORLD）已在 `m27-wb-octree-fx.js` 的 WGSL 源串注入里
> 完整实现**，probe 双路线闸门已验证通过（镜头/揭幕/缓存/观赏全 ✅）。**唯一残差** = LOD 尘埃期是
> splat 缩成的小软高斯，而非 m31 那种精确 1.3px 硬圆盘颗粒。**完成方案见
> `docs/04-开发文档/LOD路线微尘颗粒闭环设计-v1.0.md`**：路径 A（shader 内把软尘升级为硬颗粒，
> 复用 m27 运行时改 ShaderChunks 注册表的合法机制、fail-soft 守卫、零坐标依赖，**推荐**）／
> 路径 B（增量 CPU 坐标 m31，即"分块/增量"原意，重工程、依赖 octree CPU 坐标来源未确认）。

### 6.6.4 本次验收实测（默认 `SKEL_HANDOVER_P=0.60`）

```
L1 plateau   lit 0.0925  luma 11.4  grain 0.739
L2 钉尘      lit 0.283   （demo 真值均亮 34.5，引擎 34.6）
L4 终态      lit 0.9999  luma 152.3 grain 0.091   逐位不变
交接窗       --xfcheck：中段 132 条样本，「splat 被钉 0」= 0 条 ✅
图案差异     --patterncheck=ring,radial：orderRev 1→2、差异像素 8.5% ✅
```

## 7. 出画面速度杠杆（2026-10-17 新增：「海报少占用、L1-L4 尽早出现」）

> 终极目标：**从网格点开 → 海报尽早让位 → L1 微尘→L2 填充→L3 色调→L4 写实 的动态过程尽早可见**（观赏价值）。
> 已优化的旧项不再重复，本节只列 2026-10-17 新增的杠杆与**未动的用户定稿项**。

### 7.1 已落地的三个杠杆

| # | 杠杆 | 位置 | 作用 |
|:---|:---|:---|:---|
| 1 | ~~流式 SOG 数据预热（m30 分支 B）~~ **已撤销（实测净负收益）** | 见 §7.2 | ❌ 预热 128ms 发起，但引擎仍把 7 个 webp 全部重下（25MB×2）；**撤销后引擎下载反而 1455→1153ms**。根因：流式资源 `no-cache, must-revalidate` 无法缓存复用。**只保留 LOD 分支 A** |
| 2 | 揭幕轮询「挂载即启动」+ 120ms | `ShowcasePage` 消息 effect（iframe load 监听之后） | 旧链路等 `viewer-loaded`（引擎 boot 完）/ LOD 等 `first-frame` 才开轮询，且粒度 400ms ⇒ L1 已起跑却没人看。现在挂载那一刻就盯 `__wbSkeleton.state()` / `__wbOctreeFx.state()`（纯读、try/catch 兜底），L1 一置位即被 120ms 捕获 |
| 3 | 淡出 500→300ms（父页常量 + CSS 同源） | `ShowcasePage.tsx:1302` + `ShowcasePage.css` | 直接减少纯遮挡 200ms；且该计时结束才发 `wb:poster-lifted`（通知引擎恢复瓦片并发解码）⇒ 解码也提前 200ms |

**铁律**：`POSTER_FADE_DURATION_MS` 必须与 CSS `.sg-modal-poster` 的 `transition: opacity` 时长**同源**，否则淡出中途 abrupt 摘层 = 「啪」一下跳变。

### 7.0 ★ 揭幕「必须有内容」闸门（正确性前提，比提速更重要）
`phase ∈ {L1,L2,L4}` **且 `count > 0`**（`__wbSkeleton.state().count`）才揭。
- **原因（实测取证）**：四层会在刚武装、count 仍为 0 时就上报 `phase='L1'`（数据还在下载/解码），
  只看 phase 揭幕 = 揭开空画布 = 用户最反感的黑屏（2026-08-16 同型回归）。
- **实测验真**：`count@揭幕 = {count:1800000, phase:'L1', ready:true}` —— 让位瞬间真有 180 万点，非空揭。
- count 缺失（四层未安装/旧引擎）⇒ 本通道不揭，交给 settle 兜底与硬顶，不造成死锁。

### 7.2 前提与回退（改杠杆前必读）

- **杠杆 1 已实测证伪并撤销**（流式资源 `cache-control: no-cache, must-revalidate` ⇒ 预热副本必须回源校验 ⇒ 引擎整文件重下 = 双倍带宽）。
  ⚠️ 不许把流式 webp 改成 `immutable`：它们是同名文件，重转换原地覆盖 ⇒ 用户会**永久吃到旧模型**。
  ⇒ **「前端预热 + HTTP 缓存复用」只对 immutable 资源成立**（LOD 瓦片），本杠杆只保留 LOD 分支 A。
- 改 `m30` 必升 `index.html` 的 `?_cb=` 缓存串（否则浏览器吃旧脚本 = 改动等于没做）。
- 回退杠杆 2/3：`REVEAL_POLL_MS` 改回 400、淡出改回 500（CSS 同步）。
- 回退闸门（§7.0）：去掉 `&& hasContent` 条件（会回到可能空揭的旧行为，**不推荐**）。

### 7.5 当前实测下限与提速正解（艺术展 1.8M 点 / 25MB 流式）
```
点开 → 数据下载 1153~1319ms → 解码/上传 ~2.4s → fast-reveal 让位 3754ms → 淡出起 3874ms → 海报移除 6454ms
（移除晚点 = 主线程被解码饿住；视觉上 fast-reveal 已用内联 opacity 由合成器即时淡出）
```
- 剩余 **2.4s 是引擎原生 webp 解码 + GPU 上传**，前端杠杆到不了（需引擎 worker 解码 / 预烘焙 L1）。
- **提速正解在数据侧**：让模型走 **LOD** —— 首屏只解码最粗层（艺术展 5 个粗瓦片，远小于 25MB 全量），
  配合 m27 早揭闩锁（1 瓦片 + 300ms）+ 父页 coarseReady 通道。

### 7.6 ⚠️ 「转 LOD → ~1s」这句话未经证实，勿当结论（2026-10-18 自审）
逐条拆：
- ✅ **有效（有代码+既有实测）**：LOD 首屏只解最粗层（石头绿植园实测粗层仅 5 个 fileIndex）
  + m27 早揭闩锁 + 父页 coarseReady 通道 ⇒ 能省掉艺术展那 2.4s 的全量解码。
- ❌ **不成立**：「~1s」——**引擎 boot 是硬下限**。实测艺术展的数据请求 1153ms 才发出
  （引擎 boot 完才取数），冷启动更慢（直开探针：vendor 1517ms、mods 到 3204ms）。
  ⇒ 任何模型揭幕都不可能低于 boot，物理上到不了 1s。**合理预期是热启动 1.5~2.0s 量级，冷启动更慢。**
- ✅ **已定论（2026-10-20 实测 `HEAD`）**：LOD 路线的 `lod-meta.json` 与瓦片 `0_0/meta.json`
  **都是 `cache-control: no-cache, must-revalidate`**（叁月陶艺，count=18,976,715 / lodLevels=4 / 72 个文件名）。
  ⇒ m30 分支 A 的「LOD 预热」腿**无法命中 HTTP 缓存**，只能走 304 回源校验；"预热"这个杠杆到此为止。
  ⇒ 旧记忆「LOD 瓦片 immutable 86400」**已被证伪**（那是早期假设，从未实测）。

**要把它变成可宣称的结论，必须三步（缺一不可）**：
① `curl -I` 一个真实 LOD 瓦片看 `cache-control`（判预热腿）；
② 用**已是 LOD** 的模型跑 `node tests/probe.mjs 模型名` 对比揭幕时刻；
③ 再对目标模型跑一次真实 LOD 转换（服务端，分钟级）。

---

## 8. 闭环级探针与 LOD 取景紧凑化（2026-10-18 新增）

> 背景：用户实测反馈「萎缩一团 / 海报退出黑屏不衔接」，而旧探针只测结构（URL/请求时刻/日志）
> 测不了**画面**。本轮建立闭环级探针并修掉两个真根因。

### 8.1 闭环级验收探针（回归闸门新成员）

```
node tests/probe.mjs 模型名1 模型名2 ...   # 缺省: 新鲜水果店 叁月陶艺工作室
# 可选: --list 列库内模型 | --all 全量(≤10) | --cache2 验首慢次快
截图留档: tests/data/closed-loop/<模型名>/*.png（eyeball 证据）
```

| 判据层 | 指标 | 口径 |
|:---|:---|:---|
| 数字层（跨环境可靠） | `r = __wbCam().d / __wbSceneBound.halfExtents.length()` | 健康 ≈ 1.2~4；r>8 ⇒ 太远萎缩；r<0.35 ⇒ 内部碎片 |
| 像素层（headless 仅参考） | pngjs 裁剪到 iframe 区域后 litRatio / bboxFrac | 绝对值不可当真机（WebGL2 回落残缺），但「揭幕瞬间 count=0⇒黑屏」「bbox 占比骤变」仍可判 |
| 时序层 | revealPoster / 海报撤除 / 首个数据请求 / 四层日志 | 海报撤除 − revealPoster 应 ≤ ~0.5s（被饿 = 主线程阻塞信号） |
| 取证层 | 全量控制台日志 + octree 资源内省 + 关键时刻截图 | 防「假红/截断日志」误导 |

### 8.2 本轮修掉的两个真根因（均有探针前后对比）

| 根因 | 证据 | 修法 | 位置 |
|:---|:---|:---|:---|
| **LOD 萎缩一团**：auto-fit 对着**全树包围盒**取景（叁月陶艺 tree.bound halfLen 258.8 vs 内容 P85 鲁棒半径 ~120，线性 2 倍虚胖；机位 r=1.42「看似健康」——病在盒子不在机位） | lod-meta 叶子瓦片分布实测 + 探针 r 前后对比（截图确认占比 ~20%→~45%） | 早揭闩锁触发时（海报尚盖着=零感知窗口）按 `STATE.center/STATE.radius`（P85）经 m12 `restore-camera` 协议重设机位 + 就地同步 sceneBound；仅显著更小（<0.7×）才动手（防误伤 legit 稀疏大场景，与非 LOD 路径同一口径） | `m27-wb-octree-fx.js`（`_cb=20261018a`）；非 noui 直开路径同类紧凑化在 `m10-renderer.js`（`_cb=20261018a`） |
| **海报撤除被饿 7.3s**：`wb:poster-lifted`（放行引擎并发解码）原在 fade 计时结束才发，而该 setTimeout 挂在与 iframe 同线程的父页主线程上，大模型解码期被饿（实测 revealPoster 5438ms → 海报纸移除 12740ms，引擎被节流多 7.3s） | 闭环探针时序层 | 淡出**开始**即发 `poster-lifted`（合成器 opacity 动画不受主线程抖动影响）；计时器只管 DOM 摘除 | `ShowcasePage.tsx` revealPoster |

### 8.3 已知边界（记录在案，勿当新 bug）

- **m19 假红（2026-10-20 已修）**：旧实现在 boot 早期（m14 已 installed、shader 尚未 patch）**当场**打
  「⛔ unknown(no-patch) 四层完全没生效」，几乎每次刷新都出现，把人引向「去查 ?webgpu」的死路。
  现改为：`⏳ 四层注入进行中 ⇒ 1.5s 后复检`；复检通过打 `✅ 复检通过（shaderPatched=true）`，
  **仍失败才升级为 ⛔ 真故障**。实测（狮子山）：`⏳` → `✅` 1.5s 内转绿。
  判据不变：以「四层链路可生效」与随后每秒的「显形模式」行为准，**不看单条 ⛔**。

### 8.4 三条「一看就像坏了」的常规日志（判读表，2026-10-20）

| 日志 | 真实含义 | 影响 POINTS 微尘层？ |
|:---|:---|:---|
| `⛔ unknown(no-patch) 四层完全没生效` | boot 早期时序（现为 ⏳→✅ 复检） | **否** |
| `[wb:fit] LOD 紧凑化跳过: 无 nodeBoundsMinMax（octree 未就绪）` | 当前模型**不是 LOD**（无 octree）的正常日志 | 否 |
| `⚠️ 字节重排未生效（dataReady=false）⇒ 显形退回「哈希模式」` | 显形**序**退化为空间哈希（图案/波纹次序不同），**非故障**。`reordered=0 skipped=0` = 序纹理通道**默认关闭**（m22），非"重排失败" | 否（本层用固定种子洗牌索引自管生长） |
| `[wb:octree-fx] [诊断] ...` 每 2s 一行刷屏 | 2026-10-20 已降噪：非 LOD 模型 8s 后打**一行**说明即停（原为连打 15 次，且 `streamT` 打印 `Date.now()-0` 的垃圾巨值） | 否 |

> 判读口径：这三条都不代表画面会坏。真正的坏信号是「海报撤除时 `count=0`」（黑屏闸门）、
> `[wb:points] ⚠️ 构建中止`（本层失败原因）、以及 `__wbPoints.state().reason` 非 null。
>
> **★ `window.__wbLodRoute` 是死判据（2026-10-20 grep 全库 0 处赋值）**：m19 里
> `if (lodRoute && lodRoute.isLod && octreeFx)` 这条 LOD 分支**永不执行**。LOD 模型之所以
> 不误报 ⛔，是因为它同样走 GLSL 回落（m27 `pushGlslFallback` + m14 注入成功，日志有
> `✅ GLSL 回落四层通道首帧推送`）⇒ `shaderPatched=true`。**后续禁止再基于 `__wbLodRoute` 做判断**；
> 判 LOD 请用 `__wbOctreeFx.state()` 的 `coarseReady / count / materials`。
>
> **★ probe C4 判据来源（2026-10-20）**：LOD 模型的 `count@揭幕` 常显示 `count:0 / phase:idle`
> （那是 `__wbSkeleton` 读数），真实判据是 `probe.mjs:420` 的三条件 OR
> `skel.count>0 ∨ oct.coarseReady ∨ oct.count>0`，LOD 靠后两者。输出已补上判据说明，
> 避免复审者误判为「假绿」。
- headless 渲染是 WebGL2 回落（uRevealP 直通、画面糊），像素层仅作相对参考；帧级画质与
  四层渐进观感**必须真机确认**（既有铁律）。
- LOD「第一次慢第二次快」= 浏览器 HTTP 缓存（no-cache 资源回源 304 + 内存缓存仍显著快）
  + JS 引擎预热，正常现象非缺陷。

### 7.3 用户定稿项（不得擅自改动）

| 项 | 定值 | 出处 |
|:---|:---|:---|
| L1 最短观赏 3s（`L1_MIN_MS/L1_MAX_MS` 与 L1 平台期） | 不得缩短 | 2026-10-04 用户令「避免一晃而过」；2026-10-06 曾违规降到 260ms 已撤回 |
| 海报压暗 32%（`?posterdim=1`）**默认关闭** | 保持默认关 | 2026-10-07 用户定稿「默认不压暗，L1 到达即无缝淡出替换」 |
| L2 填充 `spanMsFor = TONE_BASE + count/18`（上限 34s） | 未动 | 观赏节奏，属调参不属缺陷 |

### 7.4 验收口径

- 探针：`node tests/probe.mjs（全局标准探针，覆盖时间线/缓存）` —— 看「首个 webp 请求」是否从 5464ms 提前到与引擎脚本同期；
  `node tests/probe.mjs（全局标准探针，覆盖镜头/网格稳定性）` —— 揭幕信号链路不被破坏（回归）。
- **真机才是结论**：headless 绝对秒数不可当真机（既有教训）。真机判据 = 点开卡片后「海报让位时刻」与「L1 起跑时刻」间隔应 ≤ ~0.3s（轮询 120ms + 淡出 300ms），且全程无黑屏/闪回。
