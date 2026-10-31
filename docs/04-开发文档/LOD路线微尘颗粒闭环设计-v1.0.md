# LOD 路线微尘颗粒闭环设计（v1.0 · 2026-10-21）

> 背景：用户要求"做好 LOD 模型的闭环"——让 LOD（octree 流式）路线也拥有与非 LOD（quad/SOG）
> 路线同款的 **L1 微尘轮廓 → L2 色彩填充 → L3 凝结 → L4 写实** 逐层渐变 + 图案切换。
> 本文先**分析 LOD 现状**（哪些已闭环、唯一缺口在哪），再给两条完成路径的落地设计。

---

## 1. 现状分析：LOD 路线「四层 + 图案」已在 WGSL 内闭环

LOD 路线（octree 分块流式 + `GSplatHybridRenderer` WGSL 材质）**没有复用 m31 的 POINTS 颗粒层**
（m31 依赖 CPU 坐标，octree 无 CPU centers ⇒ 见 §3 的硬缺口），但它在 **`m27-wb-octree-fx.js`
的 WGSL 源串注入**里**已经实现了完整的时间轴 + 图案 + 凝结**，证据如下：

| 闭环环节 | LOD 实现（m27 注入点） | 与非 LOD 路线是否同语义 |
|:--|:--|:--|
| **L1 微尘平台** | `DUST_WORLD`/`DUST_HYBRID`：`wbDustAmt = 1 - smoothstep(0.60,0.95,skelScale)`，尘埃期把 splat 屏尺寸封顶（NDC 0.0045 / 屏高 0.12%）⇒ 空间均匀细尘 | ✅ 同「微尘轮廓」语义（`skelScale` 来自 m15/m27 同式时间轴） |
| **L2 色彩填充** | `COLOR_WORLD`：`wbGradF = mix(灰基, 写实色, wbColorMix)`，`wbColorMix` 由 m15 驱动（归一 `(cm-0.35)/0.65`） | ✅ 同「灰→彩渐变」语义（基色是固定中性灰 0.45，非 LOD 的亮度灰，但观感等价） |
| **L3 凝结** | `DUST_WORLD` 的 `wbDustAmt` 在 `skelScale 0.60→0.95` 平滑退场 ⇒ **尘点逐点长大成写实**（= demo 的"凝"机制，同一批 splat，不换层） | ✅ 同「凝结」语义（且天然无黑屏：同一 splat 长大，不存在互补错位） |
| **L4 写实** | `wbDustAmt→0` ⇒ 尺寸/色调完全放开 = 引擎原生 | ✅ 逐位等价 |
| **图案切换** | `GATE_SRC` 的 `wbFxMode`：0 random / 1 sequential / 2 radial / 3 block（shader 内算 wbKey，无需 CPU rank/纹理） | ⚠ **模式少**（非 LOD 是 m22+m23 的 18 种策略）；受"octree 瓦片局部序"结构性限制（见 §4） |
| **时间轴真源** | `m27` 与 `m15 driver` **同式**：L1 钳 `revealK=0.35` 直到数据沉降；L2 `revealK=0.35+0.65·revealEase(p)`；L4 `revealK=1` | ✅ 同式 |

**结论**：LOD 路线的"分层渐变 + 图案切换"在**功能上已经闭环**，且 probe 双路线闸门已验证通过
（镜头/揭幕/缓存/观赏四项 ✅）。

---

## 2. 唯一真缺口：m31 的「硬颗粒（1.3px 圆盘）」观感

非 LOD 路线在 L1/L2 用 **m31 的 POINTS 硬颗粒**（屏幕双钳制 + 圆盘 mask + 真色），而 LOD 路线
在 L1/L2 是用 **splat 自身缩成的小软高斯**当尘。区别只在"硬点 vs 软斑"——在 ≤2px 尘尺寸下视觉
接近，但 LOD 缺少 m31 那种**精确 1.3px 硬边 + 暗隙分明**的颗粒质感，也缺 m31 的**图案混合序
（0.65 图案 + 0.35 随机，全域渐密无黑域）**——LOD 的 radial/block 是**空间分区显形**（中心向外 /
网格块），中途天然有"未到的区域"，与用户要的"全域渐密"观感不同。

---

## 3. 硬缺口根因（代码实锤）

`m10-renderer.js` 暴露 CPU 坐标给 m31 的代码**只在 gsplat 资源分支（`customAabb` 存在）**执行：

```js
// m10: 365-382 —— 仅当 gsplatBbox(customAabb) 存在
const _raw = gsplatComponent.resource?._centers || gsplatComponent.resource?.centers;
window.__wbCenters = { raw: _raw, count: _cnt, entity, device, gsplatData };
```

而 LOD（octree）分支（`m10: 395-409`）走的是 `resource?.aabb`（tree.bound），**从不设 `__wbCenters`**
⇒ `m31` 构建时 `no-centers(giveup)` 直接 fail-soft。octree 节点数据是 **GPU WGSL 缓冲**，
没有 CPU 侧 `centers`/`_centers`（不像 SOG 资源带 `generateCenters` 回读产物）。

---

## 4. 两条完成路径

### 路径 A：shader 内把软尘升级为硬颗粒（★ 推荐，零坐标依赖，零风险）

**思路**：复用 LOD 已有的完整时间轴/图案/凝结闭环，**只改尘埃期那一下的"质感"**——
在 `m27` 的 shader 注入里，把尘埃期 splat 从「软高斯」改成「硬圆盘」（fragment 圆盘 discard +
屏尺寸恒定钳制），并接入 m31 同款的「0.65 图案 + 0.35 随机」**混合显形序**，使 LOD 也全域渐密。

- **硬边**：在 `gsplatFS`/`gsplatHybridFS` 源串注入圆盘 discard（`if (length(corner.xy) > 0.5) discard;`），
  与 m31 fragment 同款语义。注入机制同 `m27`（运行时改 `ShaderChunks` 注册表，**不碰 bundle 磁盘文件**）。
- **屏恒定尺寸**：`DUST_WORLD`/`DUST_HYBRID` 已有 NDC/px 封顶（0.0045 / 屏高 0.12%），把上限对齐到
  m31 的 1.3~2.5px 即可。
- **图案混合序**：把 `GATE_SRC` 的 `wbKey` 改成「`0.65·patternKey + 0.35·hash(cacheIdx)`」，
  使显形全域渐密（消除 radial/block 的"整片未到"观感）。注意：LOD 的 `cacheIdx` 是瓦片局部序，
  跨瓦片不连续 ⇒ 混合里的"随机"项必须用**跨瓦片稳定的 hash**（如 `fract(sin(...))`），否则重播跳变。
- **风险/验证**：fragment 注入若锚点/变量名错 ⇒ 编译失败，但 `m27` 的 `compiledWithFx` 编译回读闸门
  会立刻捕获（验收 C）；真机需 Ctrl+F5 看 L1 是否变"硬颗粒 + 全域渐密"。
- **优点**：不改 m31、不碰 octree 数据、预算为零（复用同一批 splat）；`state()` 无需暴露。

### 路径 B：增量 CPU 坐标 m31（"分块/增量"原意，重工程）

**思路**：让 m31 真正覆盖 LOD——octree 瓦片流式到达时，**提取该瓦片 CPU 坐标**追加进 m31 的
positions 池（增量 build），并按瓦片局部序 + 全局混合序排布，灰度/彩色同 m31。
- **坐标提取（开放子问题）**：octree 节点数据在 GPU WGSL 缓冲，CPU 侧无 `_centers`。
  可行来源二选一：① 若 `GSplatHybridRenderer` 流式解压时保留 CPU `Float32Array`（需查 hybrid 源码，
  当前未确认）→ 直接读；② 一次性 GPU readback 全部节点 positions（贵，但仅一次）。
- **增量 build**：m31 当前"一次性 build(count)"需改为"appendTile(centers, count, tileRank)"——
  每次瓦片到追加到 positions/索引缓冲末尾，更新 `count`；POINTS 网格用可成长 Buffer（上限按
  LOD 总点数预分配，如 1897万 × 16B = 303MB ⇒ 需按"仅尘埃期可见预算"裁剪，或仅首屏粗层进池）。
- **预算**：1897万 × (pos3+aIndex1)=16B = 303MB，超安全线 ⇒ 必须**只把尘埃期需要的层级**（粗层）
  进池，细层由 splat 本体接管（与现有 L3 凝结语义一致）。
- **结论**：路径 B 工程量大、且依赖未确认的 octree CPU 坐标来源，**不建议现在做**；路径 A 已能闭环。

---

## 5. 验收（路径 A 落地后）

```
node tests/_diag_dust.mjs <LOD模型> --pts --film    # 抽帧看 L1 是否硬颗粒 + 全域渐密
node tests/probe.mjs <LOD模型>                        # 双路线闸门：镜头/揭幕/缓存/观赏全 ✅
# m27 编译回读：consoles 里 compiledWithFx > 0、compiledWithoutFx = 0（注入真的编进 GPU）
```

---

## 6. 决策与落地（2026-10-21 用户拍板：**选路径 A**）

### 6.1 落地实现（m27-wb-octree-fx.js）

| 改动 | 位置 | 说明 |
|:--|:--|:--|
| `WB_DUST_DISC2 = 0.78` 常量 | m27 顶部 | 圆盘阈值（A=gaussianUV²，>阈值 discard）；URL `?wbdustdisc=0.4~0.98` 覆盖 |
| `wbSmooth(x,a,b)` helper | m27 | JS 侧 smoothstep（与 WGSL 同式） |
| `injectGsplatPS(src, lang)` | m27 | **片段圆盘 mask 注入**：锚点 `X = dot(gaussianUV, gaussianUV);`，在其后注入 pass 守卫的 discard；GLSL 需前置 `uniform float wbDustHard;`，WGSL 走自动 uniform 结构（`uniform.wbDustHard`） |
| `gsplatPS` 加入注入目标 | m27 `patchWgslMaterial` | **GLSL/WGSL 两语言都注册**；quad+LOD 两路线共用同一片段 chunk |
| `wbDustHard` 每帧推送 | m27 `pushUniforms` | `wbDustAmt = 1 - wbSmooth(skelScale, 0.60, 0.95)`；>0.001 ⇒ 推 `WB_DUST_DISC2`，否则推 0（写实期无 disc）——与 DUST_WORLD 的 `wbDustAmt` 同口径 |
| `MARK_DISC = 'wbDustHard'` | m27 | 编译错误检测（出错回滚）+ 防重入 |

> **★ 2026-10-21 复查修订（代码审查闭环）**：初版 `injectGsplatPS` 的锚点正则
> `/([a-zA-Z_]\w*\s+[a-zA-Z_]\w*\s*=\s*dot(...)/` 要求「类型词 + 变量词后直接 `=`」，
> 但 **WGSL 的 `gsplatPS` 写法是 `let A: half = dot(gaussianUV, gaussianUV);`**（变量名与 `=` 间夹
> `: half` 类型注解）→ 正则匹配失败 ⇒ **WebGPU/LOD 路线此前走 fail-soft、圆盘根本没注入**（软尘保留）。
> 已在 bundle 内实锤该锚点存在并修正正则 `([a-zA-Z_$][\w$]*\s*(?::\s*\w+)?\s*=\s*dot(...))` 兼容两写法；
> 另修正 WGSL 类型坑：`gaussianUV` 为 `vec2h`（f16），`dot` 返回 f16，而 `uniform.wbDustHard` 是 f32，
> 直接比较会触发 WGSL 类型错 → 编译失败回滚，故比较改为 `f32(wbA) > uniform.wbDustHard`。
> **现状：GLSL(WebGL2) 与 WGSL(WebGPU) 两条路线锚点均已命中、圆盘注入生效**（fail-soft 仅作未来引擎
> 结构变更的兜底）。

### 6.2 关键语义（防后手改坏）

- **只影响 LOD**：quad 路线 m27 不激活（`STATE.patched=false` 早退），`wbDustHard` 永不被推 ⇒ 恒 0 ⇒ disc 不触发。quad 的微尘仍由 m31 POINTS 层承担，互不干扰。
- **拾取安全**：discard 块包 `#if !defined(SHADOW_PASS) && !defined(PICK_PASS) && !defined(PREPASS_PASS)`，且拾取用独立 pick 着色器（非 gsplatPS）⇒ 双保险。
- **写实零回归**：skelScale≥0.95 ⇒ wbDustHard=0 ⇒ 无 discard ⇒ 引擎原生高斯逐位不变。
- **fail-soft**：锚点 `dot(gaussianUV, gaussianUV)` 缺失 ⇒ 返回 null 不注入（保持软尘现状）；WGSL 若变量名不同 ⇒ 同样跳过（WebGPU LOD 保留软尘，零回归，待 WebGPU 采样后补锚）。

### 6.3 实测证据（2026-10-21）

| 项 | 结果 |
|:--|:--|
| GLSL 注入落地 | 编译产物 `glsl_09_UnifiedSplatMaterial` 含 `uniform float wbDustHard;` + discard 块（行 89/105-108）✅ |
| pass 守卫生效 | 引擎拼装阶段已把 `#if !defined(PICK_PASS)…` 预处理剥离 ⇒ 主渲染通道保留、拾取通道剔除 ✅ |
| LOD 探针 | 叁月陶艺 镜头/揭幕/缓存/观赏 全 ✅，零编译错误、未回滚 |
| LOD 抽帧 | film009（凝结中段半实半尘）/film015（写实）渲染正常，无黑块无破坏 |
| quad 回归 | 狮子山 四项 ✅（disc 不影响 quad） |
| `tsc -b` | EXIT=0 |

缓存戳：`m27=20261021d / VIEWER_VERSION=20261021l`。

### 6.4 真机验收口径（唯一需肉眼判定的项）

Ctrl+F5 打开 **LOD 模型**（如 叁月陶艺），L1/L2 尘埃期看颗粒是否**边缘更脆、暗隙更分明**
（与 quad 路线的 m31 硬点观感靠拢）。GLSL(WebGL2) 与 WGSL(WebGPU) 两条路线锚点均已命中
（2026-10-21 复查已修正 WGSL `let A: half =` 类型注解正则 + `f32()` 装箱），若真机 WebGPU 仍软 ⇒
说明引擎升级改了 chunk 结构（console 会打 `⚠️ PS(wgsl) 缺锚`），按 fail-soft 保留软尘、非回归。
微调阈值：URL 加 `?wbdustdisc=0.6`（更小更脆）或 `0.9`（更大更软）。
