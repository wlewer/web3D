# 技术路线研判：官方最新开源 vs 我们的自研（WebGL2 优先）

> 背景（用户提出）：本机 GPU 不支持 WebGPU；WebGPU 在大众浏览器中尚未普及；
> 需要判断"官方开源最新技术"与"我们基于老版本开源 + 自研功能"哪条路最能解决问题，
> 并给出顶尖研发路线。

生成时间：2026-11-11 ｜ 数据来源：PlayCanvas 官方博客（2026-03 / 2026-06）、仓库实测版本、本机实测

---

## 一、官方最新技术（开源，MIT）

### 1.1 渲染器：compute-based WebGPU（engine 2.19+）

官方 2026-06 发布 **engine 2.19.0**：[New in SuperSplat: WebGPU and Streaming](https://blog.playcanvas.com/new-in-supersplat-webgpu-and-streaming-bring-huge-performance-wins/)

- 新的 **WebGPU compute 渲染器**：**culling + 投影 + GPU radix sort 全部在 compute 里**，
  最后的 顶点/片元着色器变轻（只负责把"预投影数据"画出来）；
- 官方基准（M4 Max，1298×962）：

| 高斯数 | WebGL2 fps | WebGPU fps | 加速 |
| --- | --- | --- | --- |
| 10M | 48.1 | 124.1 | 2.6× |
| 20M | 22.3 | 97.8 | 4.4× |
| 35M | 13.3 | 75.8 | **5.7×** |

- 移动端（iPhone 13 Pro Max，642×1126）：1M–4M 区间 WebGPU 约为 WebGL2 的 **2.1×**；
- 官方称 **WebGPU 覆盖约 85% 用户**（caniuse），其余**自动回退 WebGL2**，
  且"**两条路径渲染结果一致**"（原话：both paths are built to render identically）。

### 1.2 流式：Streamed SOG（splat-transform 生成）

- **SOG（Spatially Ordered Gaussians）** 的扩展，由开源 `splat-transform` 生成：
  1. 多次**抽稀**产出多级 LOD；
  2. 把每级切成**小块（chunk）**，viewer 按需取；
- Viewer 策略（官方描述）：
  - **先下载最低 LOD**，几乎立刻出完整画面；
  - 再按**高斯预算**（桌面宽松、移动收紧）渐进补高层；
  - 例：某博物馆场景顶层 24M 高斯，"几乎瞬间出现，随探索逐渐清晰"。
- 2026-03 的 [Walk Mode / Streamed LOD](https://blog.playcanvas.com/new-in-supersplat-walk-mode-streamed-lod-and-easy-upload/) 提到 **engine 2.17.0**：
  "**WebGL2 与 WebGPU 双双大幅提升帧率**"+"**改进的 LOD 选择**"+"**设备感知优化**"。

### 1.3 生态位

| 组件 | 仓库 | 作用 |
| --- | --- | --- |
| PlayCanvas Engine | `playcanvas/engine` | 渲染引擎（GSplat 组件、octree LOD） |
| SuperSplat Viewer | `playcanvas/supersplat-viewer` | 看模型（本项目 viewer26 的来源） |
| splat-transform | `playcanvas/splat-transform` | 格式转换 + LOD 生成 + 分块 |

---

## 二、我们仓库的现状（实测版本）

| 组件 | package.json 声明 | 实际安装 | 说明 |
| --- | --- | --- | --- |
| `@playcanvas/supersplat-viewer` | ^1.19.1 | **1.29.0** | 声明与实装已脱节 |
| `playcanvas`（engine） | ^2.18.0 | **2.21.1** | 但 **viewer26 bundle 内嵌 2.20.6** |
| `@playcanvas/splat-transform` | ^1.10.2 | **3.10.3** | LOD 生成能力来自这一版 |
| `@sparkjsdev/spark` | ^2.2.0 | 2.2.0 | vr-lab 默认路径（three.js/WebGL2） |

我们的自研增量（相对官方）：

| 能力 | 实现位置 | 官方是否有 |
| --- | --- | --- |
| **瓦片金字塔**（100/50/25/12.5%） | `vrlab-tiles/*` + 自研 WebGPU 渲染器 | 官方是 **octree + Streamed SOG**（等价但不同实现） |
| **调度层**（视锥→像素重要度→预算→自适应选档→滞后→LRU） | `gpu/tileStreaming.ts`、`GpuLabPage` | 官方有"预算渐进"，但**没有**我们能调的这些旋钮 |
| **v3 量化 32–33 B/高斯** | `gen-vrlab-webgpu-bundle` | 官方 SOG 用 webp 分块（体积相近） |
| **静止帧冻结**（相机不变跳过 proj+sort） | `splatRenderer.staticSkip` | 未见于官方文档 |
| **DRS 自适应分辨率** | `splatRenderer.setRenderScale` | 未见于官方文档 |
| **自研 WebGPU 内核**（compute 排序 16384 桶 + EWA + AA + SH） | `gpu/wgsl.ts` | 官方 2.19 已提供**同类** compute 渲染器 |

> 结论：**渲染内核和流式格式，官方已经追平甚至更强**（GPU radix sort、设备预算）。
> 我们的**真正增量在"调度可调性 + 稳定/分辨率自适应"**，而不是渲染内核本身。

---

## 三、关键矛盾：我们代码里"LOD 必须 WebGPU"与官方"两路一致"冲突

我们 `viewer26/index.html` 内注释：

> "LOD 流式模型必须走 WebGPU，否则渲染残缺但不报错（实测 4739 点只出 2562 点）"

但官方 2.17+ 明确"WebGL2 与 WebGPU 都做了大幅优化"，2.19 说"两条路径渲染一致"。

**本轮实测（同一 LOD 资产，fork 内强制两条路径）**：

| 路径 | 路由 | 覆盖 | 亮度 |
| --- | --- | --- | --- |
| `?webgpu=1` | webgpu | 13.8% | 0.0518 |
| `?webgl=1` | webgl（notice=fallback） | **23.3%** | 0.1046 |

⇒ 我们这版 viewer 两条路径结果明显不同（13.8% vs 23.3%）。

### 3.1 ✅ **已验证：升级到官方最新版后，WebGL2 与 WebGPU 渲染一致**

把本地已装的 **`@playcanvas/supersplat-viewer@1.29.0`** 官方产物部署到
`backend/static/supersplat-viewer-official/`（补上 `settings.json`）后实测同一 LOD 资产：

| 路径 | 覆盖 | 亮度 | 梯度 |
| --- | --- | --- | --- |
| 官方 viewer 默认（WebGPU） | **23.2%** | 0.1081 | 0.00762 |
| 官方 viewer `&webgl=1`（强制 WebGL2） | **23.3%** | 0.1035 | 0.00815 |

**两条路径覆盖几乎相同（23.2% vs 23.3%），画面相关度≈1** ⇒ **WebGL2 能完整渲染 LOD**。

**结论（重要）**：
> 我们代码里"LOD 流式必须 WebGPU，否则渲染残缺"的结论，是**我们这版 viewer26（含四层 GLSL 注入等补丁）**的限制，
> **不是引擎/格式的限制**。升级到官方最新 viewer 即可让 **WebGL2（大众浏览器）完整跑流式 LOD**。

这意味着用户的约束（"GPU 硬件不支持、WebGPU 不普及"）**不再阻塞**：
走官方最新版 + WebGL2，即可覆盖**全部**用户；WebGPU 只是性能增强（官方数据 10M 高斯时 2.6×、35M 时 5.7×）。

---

## 四、路线矩阵（评分：★1–5，★越多越优）

| 维度 | A. 官方 Streamed SOG（升级最新） | B. 我们的瓦片金字塔（现状） | C. 混合：官方流式底座 + 我们调度/量化 |
| --- | --- | --- | --- |
| **WebGL2 可用（大众浏览器）** | ★★★★★（官方保证一致） | ★☆（自研渲染器只有 WebGPU） | ★★★★★ |
| **本机可验证（无 WebGPU）** | ★★★★★ | ★（跑不起来） | ★★★★★ |
| 大模型（亿级） | ★★★★★（24M 顶层场景已上线） | ★★★★★（1.5B 夹具实测） | ★★★★★ |
| 首屏时间 | ★★★★（官方"几乎瞬间"） | ★★★★（限速 295–670ms） | ★★★★ |
| 画质/观感一致 | ★★★★★（与产品同源） | ★★★（对齐后 PSNR 21.55dB） | ★★★★★ |
| 可调性（旋钮丰富度） | ★★（官方只暴露预算） | ★★★★★（我们全套） | ★★★★★ |
| 维护/迁移成本 | ★★★★★（跟官方走） | ★★（自研渲染器长期维护） | ★★★★ |
| 顶尖性能上限 | ★★★★★（GPU radix sort） | ★★★★（我们的 compute 排序） | ★★★★★ |

---

## 五、推荐路线：**C（混合）**，三步走

### 第一步：把"WebGL2 可用"打通（最高优先级）
1. 在 fork（`supersplat-viewer-vr`）里**升级到最新 supersplat-viewer + engine**；
2. 验证 WebGL2 下 LOD 资产是否完整渲染（指标：累加点数 + 图像对比 + 覆盖）；
3. 若残缺来自我们的四层 GLSL 注入，则把**四层改为可选**（默认关闭），保住大众可用。

> 这一步若成功，"GPU 不普及/本机无 WebGPU"两个约束同时解除。

### 第二步：把我们的增量接到官方底座上
- **调度层**（预算、滞后、LRU、自适应选档）→ 作为官方预算策略的增强（可 `?budget=` 调）；
- **DRS + 静止冻结** → 与引擎无关的"体验层"，直接可用；
- **量化**（32B/高斯）→ 仅在我们自己的瓦片路径保留，或作为 SOG 之外的备选。

### 第三步：WebGPU 高端分支
- 保留我们的 compute 渲染器作为**高端增强/基准台**，与官方 2.19 的 compute 渲染器**对齐概念**（cull→project→radix sort→轻量光栅）；
- 不再在它上面堆产品功能，避免与官方重复建设。

---

## 六、对我们自研渲染器定位的调整（重要）

| 之前 | 现在 |
| --- | --- |
| "自研 WebGPU 渲染器 = 产品候选" | **"算法基准台 + WebGPU 高端分支"** |
| 追求在它上面复刻产品观感 | 观感以官方路径为准，我们只做**可调性与体验层**增强 |

理由：官方 2.19 的 compute 渲染器在 10M+ 上比 WebGL2 快 2.6–5.7×，
我们的自研内核**没有结构性优势**，且**要求 WebGPU**——与"大众可用"目标冲突。

---

## 七、下一轮要做的验证（按顺序）

1. **升级 fork**：`supersplat-viewer` → 最新（1.29.0 已在 node_modules）、engine → 2.21.1，重打包或直接用最新 viewer 产物；
2. **WebGL2 完整性测试**：同一 LOD 资产在 `?webgl=1` 下，比较"累加点数 / 覆盖 / 与原版 PSNR"；
3. **四层 GLSL 注入影响隔离**：`?wb=0` 下重测 WebGL2 LOD；
4. **本机（无 WebGPU）可用性回归**：强制 `webgl=1` 跑全流程，确认不报错、可交互；
5. 若通过 ⇒ 把"WebGL2 优先"写进产品方案，我们的工作重心转向**调度/体验层**。

---

## 八、明确"不做什么"

| 不做 | 原因 |
| --- | --- |
| 不再扩建自研 WebGPU 渲染器（除非官方路径解决不了） | 官方 compute 渲染器已覆盖，且要求 WebGPU，违背大众可用 |
| 不在 showcase 上直接改 | 由用户明确：复制 fork 演进，验证后再迁移 |
| 不再用"少下载"当首帧优化 | 实测首帧与字节无关（§18） |


---

## 九、实测（无 WebGPU 环境）：官方最新版 vs 我们这版

方法：页面脚本执行前 `Object.defineProperty(navigator,'gpu',{get:()=>undefined})`，
**模拟"根本没有 WebGPU 的大众浏览器"**；同一 LOD 资产、同一机位、同一画幅。

### 9.1 1280×720（LOD 资产：核桃）

| 查看器 | 首帧 | 稳定 fps | 覆盖 | 致命错误 | navigator.gpu |
| --- | --- | --- | --- | --- | --- |
| **官方 supersplat-viewer 1.29.0** | **1203 ms** | **60.1** | 23.3% | 0 | undefined |
| 我们的 fork（viewer26） | 1867 ms | 41.0 | 23.3% | 0 | undefined |

⇒ 官方版：**首帧快 36%、帧率高 47%**（41 → 60），画面覆盖相同、零错误。

### 9.2 1920×1080（LOD 资产）

| 查看器 | 首帧 | fps | 覆盖 |
| --- | --- | --- | --- |
| 官方 1.29.0 | 1261 ms | **55.6** | 9.9%（机位不同） |

⇒ **纯 WebGL2、无 WebGPU、1080p 仍有 55.6 fps** ⇒ 大众可用性成立。

### 9.3 ⚠ 迁移代价：官方 1.29 **不支持 .spz**

同一 `.spz` 资产：

| 查看器 | 结果 |
| --- | --- |
| 官方 1.29.0 | ❌ `No parser found for resource: euro-d25-sh3.spz` |
| 我们的 fork（viewer26） | ✅ 出画（首帧 1771 ms / 57.7 fps） |

原因：官方解析器只注册 `ply / sog / compressed.ply / meta.json / lod-meta.json`；
**`.spz` 支持是我们自己打的补丁**（`mods/m12-entry.js` 的 `_patchSpzSupport`）。

⇒ 升级到官方版**必须把 SPZ 解析补丁一并移植**，否则会丢失现有 SPZ 资产能力。

---

## 十、结论：哪条路最"能解决"（按证据）

| 结论 | 证据 |
| --- | --- |
| **WebGL2 完全能跑流式 LOD**（不是必须 WebGPU） | 官方 1.29 在 `navigator.gpu=undefined` 下 60 fps / 23.3% 覆盖 / 0 错误 |
| **官方最新版在 WebGL2 上明显优于我们这版** | 同资产：1203 ms / 60.1 fps vs 1867 ms / 41.0 fps |
| **我们必须保留的增量** | ① `.spz` 解析补丁 ② 四层/模板等产品化 Mod ③ 调度层（预算/滞后/DRS/静止冻结） |
| **自研 WebGPU 内核不再是瓶颈解法** | 官方 2.19 compute 渲染器已覆盖且更强；我们内核仅作高端分支/基准台 |

### 推荐落地顺序（下一步）

1. **以官方 1.29.0 为新基线**，建立 `supersplat-viewer-next/`；
2. **移植三样东西**：SPZ 解析补丁 → 四层/模板 Mod（可选开关）→ 我们的调度层；
3. **每移植一项就测**：无 WebGPU 下的首帧 / fps / 覆盖 / 错误数（用 `probe-webgl2-only.mjs` 作门禁）；
4. 达标后把结果回报给 showcase owner，按"可回滚开关"灰度。

---

## 十一、大众浏览器（无 WebGPU）容量阶梯实测

环境：`navigator.gpu = undefined`（模拟无 WebGPU 的大众浏览器）、1280×720、next 基线（官方 1.29）。

| 资产 | 内容体积 | 首帧 | fps | 覆盖 | 错误 |
| --- | --- | --- | --- | --- | --- |
| chunk0（小） | 0.93 MB | 1299 ms | 60.2 | 38.6% | 0 |
| euro-d25 LOD | 9.60 MB | 1386 ms | 60.0 | 27.4% | 0 |
| **euro-d50 LOD（1.5M 点）** | 19.37 MB | **1290 ms** | **60.4** | 27.3% | 0 |
| **核桃（365.9 MB 模型）** | 流式首帧约 11 MB | **1805 ms** | **60.4** | 23.3% | 0 |

**结论：从 1MB 到 366MB 的模型，纯 WebGL2（无 GPU 要求）都能 1.3–1.8 s 出画、稳定 60 fps。**
大模型的体积不影响首帧——因为流式只取当前视角所需的小部分（核桃首帧只下约 11MB ≈ 3%）。

### 新旧对照（同一 1.5M 点资产、无 WebGPU）

| 查看器 | 首帧 | fps | 覆盖 |
| --- | --- | --- | --- |
| 我们的 viewer26 fork | 1953 ms | **54.9**（门禁 55 未过） | 27.3% |
| **官方 1.29（next）** | **1360 ms** | **60.1** | 27.3% |

⇒ 官方版**首帧快 30%、帧率达标**；旧版在 1.5M 量级已触及 60fps 边界（54.9）。

### 这对"顶尖研发路线"的含义

| 判断 | 依据 |
| --- | --- |
| **不需要 GPU 硬件就能覆盖大众** | 全部测例在 `navigator.gpu=undefined` 下 60fps |
| **不需要重造渲染器** | 官方 WebGL2 路径已达标；我们的自研 WebGPU 内核转为高端增强 |
| **我们的增量应放在"体验层"** | 预算调度/DRS/静止冻结等官方未提供的能力 |
| **资产侧成本很低** | SH0 转换 2.6 s/资产，体积与 SH2 差异仅 5% |
