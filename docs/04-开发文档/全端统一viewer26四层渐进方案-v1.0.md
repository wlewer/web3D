# 全端统一 viewer26 四层渐进方案 v1.0

> **目标**：全端（桌面 + 手机）统一到 PlayCanvas viewer26 引擎，实现
> **「从一而终都是一个模型」**的连续成形：single-file 拿到空间均匀的完美薄膜，
> SOG 拿到属性渐进的微尘→成形。桌面渲染栈重做，画质调优按 PlayCanvas 方式重来。
>
> **日期**：2026-09-30　**状态**：方案设计（阶段 0 待核验后进入实施）
> **本文所有结论均经代码核验，核验点标注证据行号；未核验项一律标「待核验」，不臆断。**

---

## 一、结论摘要（先看这个）

| 目标 | 是否可行 | 路径 | 现有基础 |
|---|:---:|---|---|
| single-file(.splat/.spz/.ply 定长) 完美均匀薄膜 | ✅ | 空间维度渐进：`splatId >= uRevealK` 门控 | **已实现 + 已验证**（m14，A/B 坐实） |
| SOG 连续成形、一个模型 | ✅ | **属性维度渐进**：`means+sh0` → `quats+scales` → `shN` 分批 | 待实施（本文新增设计） |
| 全端统一 viewer26 | ✅ | 桌面新建隔离入口，逐步灰度 | 手机端已默认开启 |
| 画质调优（ACES/锐化） | ✅ | **非作废**——ACES 是引擎原生 `camera.toneMapping` | 待对齐 |
| 「blur 0.12 / 锐化全部作废」 | ⚠️ **该前提不成立** | 见 §6，是换配置方式而非推倒重来 | — |

**核心洞察**：渐进有两个**正交维度**——

- **空间维度**：哪些点先出现 → 均匀薄膜（single-file 走这条，靠字节重排 + `splatId` 门控）
- **属性维度**：点的属性何时完整 → 微尘→成形（SOG 走这条，靠属性子块分批）

两者**都是同一个 SplatMesh 连续成形、零跳变、零交棒**，只是渐进维度不同。
这解决了「SOG 不能字节重排 ⇒ 拿不到均匀薄膜」的死结：**SOG 不需要重排，改走属性维度即可**。

---

## 二、现状与事实基础（逐条核验过）

### 2.1 引擎侧能力（已存在）

| 事实 | 证据 |
|---|---|
| m13/m14/m15 模块真实存在 | `mods/m13-progressive.js`、`m14-wb-core/order/reveal.js`、`m15-wb-skeleton.js` |
| 显形闸门 `if (float(splatId) >= uRevealK) return false;` | `m14-wb-reveal.js:11` |
| 「显形只与 splatId 有关，与 CPU 排序、与相机无关 ⇒ 空间均匀」 | `m14-wb-reveal.js:12` |
| **核心前提 `splatId` = 显形槽位已由 A/B 实验坐实** | 方案文档 §1700-1710：终态 A `lit=11188`/B `11189`（差 28≈无损），低水位 A 各格都在、B 右下 70/428 明显 uneven |
| 安全降级：重排/注入失败时闸门保持 `uRevealK=1e9`（不裁点，不黑屏） | `m14-wb-reveal.js:15` |
| 时间轴 `e=k^0.9` 与桌面同源 | `m14-wb-reveal.js:243` |
| ACES 是引擎原生能力 | `TONEMAP_ACES=3`（`index.bundle-legacy.js:17476`）、`camera.toneMapping`、`defines.set("TONEMAP",...)`（:20128） |

### 2.2 开关现状（关键）

| 端 | 入口 | m14 默认 | 切换方式 |
|---|---|:---:|---|
| 手机 | `mobile-apps/capacitor-app/www/viewer.html` | **开** | `?wb=0` / `?wb=m14off` 关 |
| 桌面 | `backend/static/supersplat-viewer26/index.html` | **关** | `?wb=1` 或 `localStorage['wb:m14']='1'` 开 |

- 桌面默认关的原因（方案文档 §1757-1771）：桌面 `PlaycanvasViewer` / `ModelPreviewModal` /
  `StreamingTestPage` / `AnnotationLayer` **四个组件共用同一个 `index.html`**，
  一旦默认开就会全量影响；故用「两条入口各自独立」做隔离。
- **注意**：`index.html` 里那条「m14 技术前提尚未实测坐实」的注释**已过时**——
  §1700 的 A/B 实验已推翻该判断，见 §2.1。

### 2.3 SOG 的真实情况（本方案的关键修正）

| 项 | 结论 | 证据 |
|---|---|---|
| SOG 被 m14 重排排除 | ✅ 属实 | `m14-wb-order.js:19` 白名单 `.splat/.spz/.ksplat` + magic 排除 `ply\|PK`；`:80`「ZIP/SOG 按 32B 切会打乱数据」 |
| SOG 数据在 CPU 侧无可重排连续 blob | ✅ 属实 | means/quats/scales/sh0 解码为 webp 纹理直传 GPU |
| **「SOG 原生按 webp 瓦片流逐步补齐」** | ❌ **不成立** | `SogParser.loadTextures`（`vendor-engine.js:68908`）中 `subs=["means","quats","scales","sh0","shN"]` 是 **一次性 `forEach` 并行加载**，无分阶段逻辑 |
| ⇒ SOG 目前**根本没有渐进** | ✅ 事实 | 整批上传后一次性出现 |

**这段修正很重要**：不能把方案建立在「引擎已具备 SOG 原生渐进」的假设上——它没有。
但 `subs` 的天然优先级给了我们一条更好的路（见 §4.2）。

### 2.4 桌面现状：为什么是「两个模型」

方案文档 §415 原文：

> L1/L2/L3 渲染的**都是同一个对象**——骨架 `THREE.Points`（PLY 侧）/`SogSkeleton`（SOG 侧）；
> 只有 L4 换成真高斯泼溅。**渲染对象只有两类。**

即桌面栈本质是 **骨架 → 泼溅 交棒**（两类渲染对象、一次交叉淡化）。
而引擎原生是**一类对象**（同一个 SplatMesh 靠门控/属性逐步成形）。
这就是「从一而终一个模型」的差异根源，用户的直觉正确。

---

## 三、目标架构

```
                    ┌─────────────────────────────────┐
                    │   viewer26 (PlayCanvas) 统一渲染  │
                    └─────────────────────────────────┘
                                    │
        ┌───────────────────────────┼───────────────────────────┐
        │                           │                           │
   single-file                    SOG                      画质层
 (.splat/.spz/.ply 定长)       (.sog / meta.json)       (引擎原生后处理)
        │                           │                           │
  空间维度渐进                 属性维度渐进              camera.toneMapping
 m14 字节重排               SogParser subs 分批            = TONEMAP_ACES
 + splatId 门控          means+sh0 → quats+scales → shN   + 引擎 fx 链锐化
        │                           │
   均匀薄膜                    微尘→成形                  （见 §6）
        │                           │
        └─────────── 同一个 SplatMesh，零交棒 ───────────┘
```

---

## 四、分格式实施方案

### 4.0 先回答方向问题：是「复刻 demo」还是「引擎自己重做」？——**是复刻**（有移植证据链）

引擎原本没有四层，m13/m14/m15 是**把 demo 的算法移植进引擎、再用引擎原生机制承载**：

- `m14-wb-core.js:4,7` 头部明写
  `port from: src/.../skeleton/bitReverse.ts @ 2026-09-28` + `dotTuning.ts 数值部分（calibrateSkeletonPointSize :137）`
- `m15-wb-skeleton.js` 头部逐项列出桌面真源：
  `applyDensityThin()`（L3 色调通道）、`finishTone()`（色调锁）、
  `FILL_TONE_MIN=0.4`/`FILL_TONE_MS=5000`、`OUTLINE_RATIO=0.35`/`OUTLINE_MAX_POINTS=1e6`
- m15 头部给出**同构论证**（为何能等价替换桌面「抽样子集」）：
  > 桌面骨架 = 独立 THREE.Points（抽样子集）；引擎只有一个 GSplat 数据集 ⇒ **骨架就是显形序前缀**。
  > m14 已把字节按「Morton 空间序 ∘ 中位尺寸桶轮转」重排 ⇒ **任意前缀在空间上均匀铺满全场**
  > ⇒ 前缀 35% = 空间均匀的骨架，**与桌面抽样子集等效**。

⇒ 结论：**用引擎原生的 `splatId` 门控，承载从 demo 移植过来的四层算法**，
既拿到「一个模型」，又保住 demo 的算法资产。这是本方案与「让引擎自己重做四层」的根本区别。

### 4.0.1 ⚠️ 覆盖度审查：哪些移植了、哪些**没有**（决定能否达到 demo 效果）

| demo 核心能力（`skeleton/`） | 引擎侧 | 状态 |
|---|:---:|:---:|
| `bitReverse` / `stripedIndex` / `orderSlotsBySize`（显形序） | `m14-wb-core`（port from 标注） | ✅ 已移植 |
| 尺寸桶轮转 `orderSlotsStriped`（修分段退化） | `m14-wb-core` | ✅ 已移植 |
| `OUTLINE_RATIO=0.35` / `OUTLINE_MAX_POINTS` | `m15` 常量 | ✅ 已移植 |
| `FILL_TONE_MIN=0.4` 色调通道 + `finishTone` | `m14-wb-core:352` + `m15` | ✅ 已移植 |
| `e=k^0.9` 时间轴 | `m14-wb-reveal:243` | ✅ 已移植 |
| `splatId` 门控（承载机制，引擎原生） | `m14-wb-reveal:11` | ✅ 原生能力 |
| `VoxelSet` 抽样/体素去重 | 无 —— 由「前缀」等价替代（m15 已论证） | ✅ 等价替代 |
| **`calibrateSkeletonPointSize`（点径定标）** | `m14-wb-core:366` **仅定义+导出，全 mods 零调用点** | ⚠️ **移植未接通** |
| **`auditOutlineCoverage` 覆盖率实测 + `skelCov` 门控** | **全 mods 零命中** | ❌ **缺失** |
| **`drawCapFor` 密度上限（防糊白面）** | **全 mods 零命中** | ❌ **缺失** |
| **`computeDenseBBox` 密集盒（离群点鲁棒）** | **全 mods 零命中** | ❌ **缺失** |

**⇒ 判定：「形」已达到，「质量保险」未移植。**

引擎侧已拿到 demo 的**均匀性**（A/B 坐实）与**观感参数**（色调/比例/时间轴），
但 demo 之所以能「完整稳定测试通过」，靠的是下面**三项自适应门控**，目前引擎都没有：

| 缺失项 | demo 用它做什么 | 引擎现状 | 不补的后果 |
|---|---|---|---|
| 覆盖率实测闭环 | 实测屏幕投影 `skelCov≥0.8` 才进 L3（「先填满再写实」硬门控） | 用**固定** `OUTLINE_RATIO=0.35` 代替 | 重排成功时等效；**但重排失败降级时会静默退化成不均匀，且无人发现**（无实测兜底） |
| 密度上限 | `drawCapFor(silPx)` 按实测轮廓面积**动态**算，防糊白面（场景76M 实证） | **固定比例**，与分辨率/取景无关 | 不同分辨率、不同取景下**点密度失控**，复现「糊白面」风险 |
| 密集盒 + 点径定标 | `getDenseBBox()` 抗离群点 → `calibrateSkeletonPointSize(diag)` | 定标函数**未被调用** | 离群点撑大包围盒 ⇒ **点径偏大**；点径口径与 demo 不一致 |

**★ 硬性要求（回应用户「必须按 demo 已稳定测试的效果来」）**：
统一后**不允许低于 demo 的质量基线**。因此 §5 阶段 3 之前，必须先把这三项门控补齐（见 §4.3），
且**验收判据直接沿用 demo 的 `verify-four-layer.mjs` 口径**，不另立较低标准。

### 4.0.2 ⚠️ 圆 mask 审查：终版分析的「圆点精灵」主张在引擎侧是**退化**而非提升

（回应 2026-09-30 用户终版分析「圆点精灵 = PS 里 `alpha *= smoothstep(0.5,0.25,len(uv-0.5))` 圆形软边」）

#### 代码事实：两边的「原子」根本不是同构

- **demo 的原子 = three.js `THREE.Points`（屏幕方点）+ 圆形 alpha 贴图**
  `loadSogs.ts:271-280`：
  ```js
  const dot = getDotTexture();
  const mat = new THREE.PointsMaterial({ color: ..., opacity: DUST_OPACITY, ...(dot ? { map: dot } : {}) });
  ```
  three 的 `Points` 只能画**屏幕空间的方点**；`map: dot`（圆形 alpha 贴图）是把方点**裁成圆**的唯一手段。
  ⇒ demo 用圆 mask **不是观感目标，而是 three Points 能力约束的产物**（原子只能是硬方点，必须裁圆）。
- **引擎的原子 = 真高斯椭球（连续 alpha 高斯衰减，天然软圆）**
  `gsplat_default$3`（PS chunk）：`output.gaussianUV = corner.uv` —— 每个 splat 是个 quad，
  PS 用**中心原点的局部坐标 `gaussianUV`** 做软圆衰减（中心半透、向外渐隐），已是连续的软圆斑。
  ⇒ 引擎**天生就有比「方点裁圆」更优的软圆原子**，根本不需要、也不应该退化去模仿 three Points 的圆 mask。

#### 加圆 mask 在引擎侧的真实副作用（为何是退化）

| 维度 | demo（方点裁圆） | 引擎加圆 mask | 后果 |
|---|---|---|---|
| 原子 | 硬方点 → 圆 mask → 圆点 | 软高斯 → 圆 mask → **硬边圆斑** | 中大型高斯（写实期）被套硬边，叠加出现「硬币叠硬币」的硬切割感 |
| 半透明叠加 | 实心圆点 × `DUST_OPACITY` | 硬边圆斑 × alpha | 硬边在写实期**可见**，正是 demo 想避免的脏糊 |
| 尘埃期（1.5px） | 圆点 | 高斯 + 圆 mask | `gaussianUV` 范围极小，硬边不可见，**加 mask 收益 ≈ 0** |

⇒ **引擎原子（真高斯软圆）在形态上已经超越 demo 的「方点 + 圆 mask」手段**。
   圆 mask 在引擎侧是「向 demo 的实现手段退化」，且对写实期引入硬边风险，**净收益为负**。

#### 正确的「达到 demo 效果」路径 = 量化指标对齐，不是机制模仿

demo 的观感是经过 `verify-dust-quality.mjs` 像素量化校准到基准的：
`grain 0.346 / 均亮 63 / 覆盖率 35.5%`（蝴蝶基准图，同口径）。
「达到 demo 效果」应朝**这个量化目标**调参，而非模仿 three Points 的圆 mask 机制。

⇒ 引擎已实现（真高斯 + alpha 调制【2026-09-30 已落地】+ 屏幕恒定点径【`wbDepth×0.0014`】）
   **方向正确且原子更优**，下一步是**量化校准系数**（用 `verify-dust-quality.mjs` 同口径
   对引擎出帧截图做 `grain / 均亮 / 覆盖率` 比对），而非加圆 mask。

**★ 结论：圆 mask 不做。** 与 §4.0.1 的「三项质量门控」不冲突——门控是「不糊/不脏/均匀」的保险，
   圆 mask 是「观感机制」，两者解决不同问题；门控必须补，圆 mask 必须否。

### 4.0.3 量化比对实测（2026-09-30）：引擎 L2 未达 demo 观感，根因=颜色语义而非空间均匀

**方法**：同模型同字节（`butterfly.spz`，引擎侧从 5173 同源下载）、同口径（`dust-metrics.mjs`
单一真源）。引擎出帧走 `verify-engine-dust.mjs`（轮询 `__wbSkeleton.state().phase` 进 L2 瞬间
截纯薄膜帧，页面内 rAF+drawImage 抓帧）；demo 纯薄膜走 `verify-demo-dust.mjs`（ramp.k=0.084 /
fill.k=0.000 时刻）。demo 脚本 `verify-dust-quality.mjs` 对小模型会漏纯薄膜窗口（实测抓到
彩%=28.2 的终态帧），必须用独立慢速脚本。

**四帧同口径硬对比**：

| 帧 | cov% | innerCov% | uniCV | sat | grain | 彩% | 均亮 |
|---|---|---|---|---|---|---|---|
| **引擎 L2** | 10.0 | 22.1 | 0.675 | **45.3** | 0.216 | **64.2** | 63.6 |
| 引擎终态 | 24.6 | 48.3 | 0.435 | 57.1 | 0.108 | 79.9 | 115.6 |
| **demo L2**（当前真实） | 28.1 | 30.3 | 0.533 | **7.8** | 0.474 | **3.6** | 110.3 |
| demo 终态 | 36.4 | 37.4 | 0.535 | 32.6 | 0.53 | 30.4 | 113.4 |
| demo 文档基准（用户目标） | 35.5 | 36.2 | 0.47 | 8.3 | 0.346 | — | 63 |

**根因（已用反事实实验实锤）**：把引擎 L2 帧做「灰白化+提亮」离线模拟后重算，
**innerCov 35.1 / uniCV 0.487 / sat=0 / 均亮 100.7 —— 四项核心指标全部落入 demo 区间**。
⇒ 差距**不是**空间均匀性（SPZ 跳过 32B 重排的影响远小于预期，uniCV 偏高主因是蝴蝶
翅膀明暗结构 + 暗色像素跌破亮度阈值被误判背景），而是**颜色语义错误**：
- demo L2 =「亮灰白**无色**微尘」（sat 7.8，均亮 110，像细雪/尘埃）
- 引擎 L2 =「暗**彩色**写实渲染」（sat 45.3，均亮 63.6，35% 前缀真高斯 × tone 压暗 = 暗真实色）

机理：demo 的 L2 骨架是**独立亮灰白点云**（dotTuning 的尘埃色），填充期真实色才从暗到亮接入；
引擎无独立骨架载体，用 35% 前缀真高斯近似骨架，颜色=真实色 × tone(0.4→1.0)，tone 低位时
是「暗彩色」而非「亮灰白」。m15 的 tone 通道（rgb 调暗）只对齐了「暗→亮」的时间轴，
**没有对齐「灰白微尘 → 真实色」的颜色轨迹**。

**修复方案（已验证方向，待实施）**：主 VS 颜色注入处加**灰白混合**——
`rgb = mix(vec3(亮灰白), 真实色, toneP)`（toneP = 填充进度），即 L2 期显示亮灰白微尘、
随填充渐进「点亮」为真实色。与既有 alpha 调制（03df881）、尺寸收细同轴（smoothstep 同区间），
零新增 uniform（复用 uWbTone 的进度语义或 __wbPhase.toneP）。

**另注**：grain 跨引擎（three 方点圆 mask vs 真高斯软斑）绝对值不可硬比，0.199 vs 0.474
的差主要是原子形态；cov 的对比也被亮度阈值干扰（暗像素跌破 TH=bg+28 被判背景）。
硬可比维度 = innerCov / uniCV / sat / 均亮。

### 4.1 single-file：空间维度渐进（**已就绪，直接可用**）

链路（已实现）：

1. `m14-wb-core`：移植 `bitReverse` + `orderSlotsStriped` + `e=k^0.9` 时间轴
2. `m14-wb-order`：hook `fetch`，在 **parser 拿到 bytes 之后、`GSplatData` 构造之前**重排
   （此为唯一干净时机——`new GSplatResource()` 在回调前就打进纹理了，回调里改已来不及，
   见 `m14-wb-order.js` 头部「踩过的坑」）
3. `m14-wb-reveal`：shader 注入 `splatId >= uRevealK` + rAF 推进水位

**本阶段只需做「桌面打开」这一件事**，无新开发（见 §5 阶段 2）。

### 4.2 SOG：属性维度渐进（**本文新增设计**）

**原理**：SOG 的 5 个属性子块有天然优先级——

| 批次 | 子块 | 渲染效果 | 对应层 |
|:---:|---|---|:---:|
| ① | `means` + `sh0` | 每个 splat 的位置 + 基色 ⇒ **彩色微尘点云** | L1–L2 |
| ② | `quats` + `scales` | 椭球形状成形 ⇒ **真高斯** | L3 |
| ③ | `shN` | 高阶球谐光照细节 | L4 |

**为什么可行**：

- 不需要字节重排 ⇒ **绕开 SOG 无法重排的死结**
- 全程**同一个 SplatMesh、同一批 `splatId`** ⇒ 真正一个模型、零交棒
- 与桌面 `loadSogs.ts` 的**两段式拉取思路同源**（`'silhouette'` 只拉 means+sh0，
  `'all'` 补拉 quats/scales）——**该分批思路在桌面已验证可行**，此处搬到引擎侧
- 与 `m14-wb-reveal` 的 `uWbSkelScale`（L1 期 <1 收细成尘埃）**同构**，可复用其 shader 注入框架

**实施要点**：

1. 改 `SogParser.loadTextures`：把 `subs.forEach(一次性并行)` 改为**分批串行**，
   每批完成后回调进度（复用引擎 `asset.fire("progress")`）
2. 新增 uniform `uWbSogDust`：
   - `=1` 微尘模式：shader 忽略 `quats`/`scales`，用统一小尺寸 + identity 旋转
   - `=0` 正常模式：使用真实 `quats`/`scales`
   - （注入方式与 `uRevealK` 同款，挂 `m14-wb-reveal` 的注入框架）
3. 批次切换：① 完成 → `uWbSogDust=1`；② 完成 → `=0`；③ 完成 → 终态
4. **降级**：任一批失败 ⇒ 直接跳终态（`uWbSogDust=0` + 加载全部），画面正常，无渐进

**观感预期**：所有点同时从「彩色微尘」→「成形高斯」，是**清晰度/形状渐进**，
不是「点逐渐出现」的空间薄膜。这与 single-file 的观感不同，但**同为连续成形、零跳变**。
需在验收时明确告知差异，避免拿 single-file 的标准去衡量 SOG。

### 4.3 ★ 质量门控移植（**达标 demo 效果的必要条件，不可省略**）

把 §4.0.1 表中三项「缺失」从 demo 原样搬到引擎。原则：**移植算法与阈值，不重新发明**；
若某项目前无法在引擎侧等价实现，则**该格式回退到 demo 骨架路径**（见 §9）。

#### （1）覆盖率实测闭环 —— 替代固定 `OUTLINE_RATIO`

- **移植对象**：`skeleton/outlineStandard.ts` → `auditOutlineCoverage()` / `screenDotPxFor()` / `OUTLINE_STD`
- **落到引擎**：新增 `m16-wb-audit.js`（新文件，遵守 §1572 黄线：不原地改 `mods/m13~m15`）
- **接线**：在 L2→L3 切换点调用；`skelCov < FILL_MIN_SKEL_COV(0.8)` 时**闭环放大点径重测**（≤2 轮，
  与桌面 P0-3 同口径），仍不达标则**如实上报但不阻塞**（对齐桌面「如实说明不谎称达标」）
- **★ 真正的价值**：它是**重排降级的探测器**。重排一旦失败（magic 误判、体积超限等），
  前缀将不再均匀 —— 没有实测就无法发现，会静默交付不均匀画面
- **验收**：`?wb=1` 与 `?wb=1&wb=noorder=1`（重排关）两组对照，后者必须**检出**不均匀

#### （2）密度上限 —— 防糊白面

- **移植对象**：`outlineStandard.ts` → `drawCapFor(silPx, maxDensity)`
- **落到引擎**：随（1）一同进 `m16-wb-audit.js`
- **接线**：把「固定前缀比例」升级为「前缀比例 ∩ 实测密度上限」取小值
- **★ 注意**：引擎骨架是「前缀」而非「抽样子集」，`drawCap` 的语义需从
  `min(drawCap, revealed)` 适配为 `min(drawCap, 当前显形数)`；单调 `max` 保序原则不变
  （桌面曾因「上限收紧→点更少→轮廓更小→更紧」踩过反馈死循环，见 §3.2）
- **验收**：场景 76M 等价大模型下，骨架期不出现像素饱和白面

#### （3）密集盒 + 点径定标接通

- **移植对象**：`skeleton/denseBBox.ts` → `computeDenseBBox()`；
  `dotTuning.ts:137` → `calibrateSkeletonPointSize(diag)`（引擎侧**已定义未调用**）
- **落到引擎**：在 `m16-wb-audit.js` 内调用现成的 `window.__wbCore.calibrateSkeletonPointSize`
- **接线**：
  1. 从 GSplat 数据中心抽样算 denseBBox（逐轴 2%/98% 分位，抗离群点）
  2. `diag = denseBBox.getSize().length()`
  3. `pointSize = calibrateSkeletonPointSize(diag)` → 写入 `uWbSkelScale` 基准
- **验收**：同一模型在桌面与引擎的点径口径一致（A/B 对照，允许引擎侧因渲染差异有比例偏移，但需记录）

---

## 五、分阶段实施计划（每阶段可验证、可回滚）

### 阶段 0：补齐核验缺口（**先做，决定后续取舍**）

| # | 待核验项 | 方法 | 影响 |
|:---:|---|---|---|
| 0.1 | 我们的 `.sog`（西红柿首富）是否带 `octree`/`lodLevels` | 解包看 `meta.json`；或 `resource?.octree?.lodLevels`（`m10-renderer.js:349`） | 若带 LOD ⇒ 可直接用引擎原生 SSE 流式，§4.2 工作量骤减 |
| 0.2 | 引擎后处理链是否含 sharpen/unsharp | 查 `index.html` 的 `nofx` 参数对应链路 + `m10-renderer.js` 后处理段 | 决定 §6 锐化怎么来 |
| 0.3 | 桌面交互 API 在 viewer26 的覆盖度 | 盘点：`Base3DViewer` 现有能力 vs `m12-entry.js` postMessage 协议 | 决定 §5 阶段 4 工作量 |
| 0.4 | `m14` 在**桌面** `?wb=1` 下是否同样全绿 | 跑 `verify-pc-valve.mjs`（文档 §1745 有 EXIT=0 基线） | 桌面开启的前置 |

### 阶段 1：入口隔离（零破坏，可先于阶段 0 完成）

**做法**：新建 `backend/static/supersplat-viewer26/index-wb.html`，
与 `index.html` **同样加载 `mods/*.js`**，仅 head 内联脚本改为：

```js
window.__wbM14 = true;   // 四层预览专用入口，默认开启
```

**为什么安全**：沿用方案文档 §1771 已验证的「两条入口各自独立」范式——
桌面原有四组件仍指向 `index.html`（默认关），**完全不受影响**；
只有新的四层预览入口走 `index-wb.html`。任一阶段出问题，切回 `index.html` 即回滚。

### 阶段 2：single-file 全端打通

- 桌面四层预览入口切到 `index-wb.html`
- 跑 `verify-pc-valve.mjs` 复验（必须带 `wb=1`，见文档 §1741 陷阱①）
- **验收**：闸门生效、终态可逆、空间均匀（九宫格漂移 ≤0.12）、终态 ≈ 无闸门基线

### 阶段 3：SOG 属性渐进

- 按 §4.2 改 `SogParser` 分批 + `uWbSogDust`
- **验收**（新写 `_verify-sog-progressive.mjs`）：
  ① 批次顺序正确（means+sh0 先于 quats+scales）
  ② 全程无黑屏/无跳变（连续抽帧对比）
  ③ 终态与一次性加载**像素级一致**（红线：SOG 终态全量不得降质）
  ④ 降级路径：批次失败可跳终态

### 阶段 4：桌面能力迁移

把桌面现有交互接到 viewer26 的 postMessage 协议（`m12-entry.js` 已有
`viewer-loaded` / `viewer:progress` / `viewer:first-frame` / `viewer:ready` /
`camera:state` / `pick:result`）。**按阶段 0.3 的盘点结果逐项迁移**。

### 阶段 5：画质对齐（见 §6）

### 阶段 6：灰度与切换

- 先在「四层预览 / Showcase」灰度
- 再逐步把四个桌面组件切到 `index-wb.html`
- 全程保留 `index.html` 原路径作为回滚

---

## 六、画质调优迁移（**澄清：不是作废**）

| 桌面现有（three+Spark） | PlayCanvas 对应 | 性质 |
|---|---|:---:|
| ACES（EffectComposer + OutputPass） | **`camera.toneMapping = TONEMAP_ACES`** | ✅ **引擎原生，直接生效**（`index.bundle-legacy.js:17476`、`:20128`）。桌面之所以要外接 OutputPass，是因为 three 的 `toneMapping` 对 Spark ShaderMaterial 无效；PlayCanvas 的 tonemap 是引擎管线内建，**无需后处理链** |
| 曝光 | `camera` 相关曝光参数 / `toneMappingExposure` 等价项 | 换参数 |
| 锐化（自写 unsharp，amount=0.6） | 引擎 fx 链（待核验 0.2）；若无则按 `m10-renderer.js` 后处理段自挂一个 | 待核验 |
| blur（Spark `blurAmount:0.12`） | Spark 专属参数，PlayCanvas 无对应项 | **不适用**（换引擎后此项消失，需重新定标观感） |

**结论**：
- **ACES 不是作废，是从「外挂后处理」回归「引擎原生」**——成本比现在更低。
- 真正需要重新定标的只有**锐化/blur 那部分观感**，
  且锐化大概率可走引擎 fx 链（待 0.2 核验）。
- 因此「画质调优全部作废、要推倒重来」这个顾虑**不成立**。

---

## 七、风险与缓解

| 风险 | 概率 | 影响 | 缓解 |
|---|:---:|:---:|---|
| SOG 分批后终态与一次性加载不一致 | 中 | **终态降质（红线）** | 阶段 3 验收③强制像素级比对；不一致则回退到一次性加载 |
| 桌面四个组件被 `index-wb.html` 误伤 | 低 | 桌面预览退化 | 沿用 §1771 双入口隔离；原 `index.html` 保留为回滚路径 |
| `SogParser` 改造破坏现有 SOG 加载 | 中 | SOG 不可用 | 改造包在 `?wb=1` 分支内，默认关 ⇒ 默认路径零改动 |
| 验收「假通过」 | **高（历史上踩过）** | 误判 | 强制遵守文档 §1725 三条方法论：① 先开 warmup 页（首个页面必黑）② 同水位噪声底 8.8%（容差 0.85）③ **不能用「亮像素逐档递减」当判据**（改用九宫格距离 + 终态可逆） |
| 手机端打包同步丢 m13/m14 | **中（历史上踩过）** | 手机跑旧包 | 文档 §1784：同步后必须复验 `www/index.js` 里 `m13-progressive`/`m14-wb-*` 命中数非 0 |
| splatId 前提再度被推翻 | 低 | 方案失效 | §1700 已用 A/B 坐实；且降级路径（`uRevealK=1e9`）保证不黑屏 |

---

## 八、验收矩阵（最终效果判据）

| 判据 | single-file | SOG |
|---|:---:|:---:|
| 全程**一个**渲染对象（无骨架→泼溅交棒） | ✅ | ✅ |
| 零黑屏 / 零跳变 | 连续抽帧 | 连续抽帧 |
| 空间均匀（九宫格漂移 ≤0.12） | ✅ **要求** | 不适用（属性渐进，非空间薄膜） |
| 终态与「无渐进基线」一致（不降质） | ✅ | ✅ **红线** |
| 进度单调不减 | ✅ | ✅ |
| console 无 error | ✅ | ✅ |

---

## 九、遗留与不做什么

- **不做**：为 SOG 强行做字节重排（数据按 webp 纹理存，CPU 无连续 blob，
  且已被 `m14-wb-order` 明确排除，强行为之会静默打乱数据）
- **不做**：桌面 `src/web-frontend/src/components/3d/utils/` 下加 PlayCanvas 分支
  （遵守方案文档 §1572 黄线：引擎绑定层必须在新文件里写）
- **暂不动**：`pointCloudSkeleton.ts` / `loadSogs.ts` 现有桌面四层，
  在新链路全量灰度验证通过前保持可用，作为回滚兜底

---

## 十、下一步

1. **先跑阶段 0 的四项核验**（尤其 0.1 SOG 是否带 LOD、0.4 桌面 `?wb=1` 全绿）
2. 核验结果决定 §4.2 的工作量：若 SOG 带 LOD，可直接用引擎原生流式，
   不必改 `SogParser`；若不带，则按 §4.2 实施属性渐进
3. 阶段 1（入口隔离）零风险，可与阶段 0 并行先做
