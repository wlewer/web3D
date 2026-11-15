# 3DGS 浏览器渲染 · 技术路线图（结论版）

> 本文是本轮系列分析的**总收口**：官方开源最新技术 vs 我们自研，在大众浏览器（无 WebGPU）前提下
> 该走哪条路、已经验证到什么程度、下一步怎么走。
> 所有数字均为本机实测（`navigator.gpu = undefined` 模拟无 WebGPU），可复跑。

---

## 一、结论（三句话）

1. **不需要 GPU 硬件、不需要 WebGPU**：官方最新 `supersplat-viewer` + Streamed SOG/LOD，
   在**纯 WebGL2** 下，从 1MB 到 366MB 的模型都能 **1.3–1.8 s 出画、稳定 60 fps、零错误**。
2. **不该再扩建自研渲染器**：官方 engine 2.19+ 的 compute WebGPU 渲染器（10M 高斯时比 WebGL2 快 2.6×、35M 时 5.7×）
   与 Streamed SOG 已覆盖核心能力；我们的自研 WebGPU 内核应转为**算法基准台 / 高端分支**。
3. **我们的真正增量在"体验层"**：预算调度、DRS 自适应分辨率、静止帧冻结、量化与资产流水线——
   这些官方没有或不可调，才是"自研"该发力的地方。

---

## 二、官方最新技术 vs 我们（事实对照）

| 维度 | 官方（PlayCanvas，MIT） | 我们（基于旧版 + 自研） |
| --- | --- | --- |
| 渲染器 | engine 2.19+ **compute WebGPU**（cull+投影+GPU radix sort）；2.17+ 同时优化 WebGL2 | 自研 WebGPU 内核（compute 排序 16384 桶 + EWA + AA + SH） |
| 流式 | **Streamed SOG**：splat-transform 抽稀多级 + 分块；viewer **先取最低 LOD**，按**高斯预算**渐进 | 瓦片金字塔（100/50/25）+ 自研调度（视锥→重要度→预算→选档→滞后→LRU） |
| WebGPU 覆盖 | 官方称约 **85%** 用户，其余自动回退 WebGL2，且"两路渲染一致" | 旧版 viewer 的 WebGL2 路径对 LOD **渲染残缺**（这是我们自己的补丁副作用） |
| 可调性 | 少量预算参数 | **全套旋钮**（我们强） |
| 特色能力 | walk/collision、发布流程、离线抽取 | **静止帧冻结**（抖动→0）、**DRS**、v3 量化 33B/高斯 |

---

## 三、已完成的验证（全部可复跑）

### 3.1 无 WebGPU（大众浏览器）容量阶梯

| 资产 | 体积 | 首帧 | fps | 覆盖 | 错误 |
| --- | --- | --- | --- | --- | --- |
| chunk0 | 0.93 MB | 1299 ms | 60.2 | 38.6% | 0 |
| euro-d25 LOD | 9.60 MB | 1386 ms | 60.0 | 27.4% | 0 |
| euro-d50 LOD（1.5M） | 19.37 MB | 1290 ms | 60.4 | 27.3% | 0 |
| 核桃（365.9 MB 模型） | 流式首帧 ~11 MB | 1805 ms | 60.4 | 23.3% | 0 |

### 3.2 新旧对照（同一 1.5M 资产）

| 查看器 | 首帧 | fps |
| --- | --- | --- |
| viewer26（旧） | 1953 ms | 54.9 |
| **官方 1.29（next）** | **1360 ms** | **60.1** |

### 3.3 资产流水线（解决 `.spz` 缺失）

`.spz → SOG`：2.6 s / 8.22 MB；`.spz → 两级 Streamed LOD`：7.9 s / 9.6 MB；
批量脚本 `convert-assets.mjs`：**5 个资产 45 秒**跑完，产物在 next 基线**开箱即用**。

### 3.4 SH 保真（反直觉但重要）

SH0 vs SH2：**PSNR 50.48 dB / 相关 0.9999**（单机位）⇒ 体积仅差 5%，**肉眼不可分辨**；
转换时间 2.6 s → 71 s–4 min ⇒ **默认用 SH0**，强高光资产再用 SH2。

### 3.5 工程状态

一键回归 **20/20**（含"无 WebGPU 大众可用"门禁：首帧≤2s、fps≥55、覆盖≥5%、0 错误）；
`tsc` 0 · `eslint src` 0 error · 自有单测 193/193。

---

## 四、路线（三阶段）

### 阶段 1：以官方最新版为基线（**已完成 80%**）

| 事项 | 状态 |
| --- | --- |
| 部署 `supersplat-viewer-next`（官方 1.29） | ✅ `/app/supersplat-viewer-next/` |
| 无 WebGPU 可用性验证 + 门禁 | ✅ 20/20 回归中 |
| 资产转换流水线 | ✅ `convert-assets.mjs` |
| A/B 可视对比页 | ✅ `/app/_viewer_demo/` |
| 灰度方案（零代码配置切换 + 回滚） | ✅ 文档就绪 |
| **灰度执行** | ⏳ 待你确认入口 |

### 阶段 2：把我们的增量接上（**待启动**）

| 增量 | 落地形态 | 预估 |
| --- | --- | --- |
| 预算调度（块数/高斯/内存上限） | viewer 侧配置 + 小改造 | 1 轮 |
| DRS 自适应分辨率 | 上层（选择 iframe 尺寸/缩放） | 1 轮 |
| 静止帧冻结 | **需要引擎配合**（官方无此能力） | 2 轮 |
| 资产流水线入库 | 后端上传路由双产物 | 1 轮 |

### 阶段 3：WebGPU 高端分支（**保留**）

- 我们的 compute 渲染器与官方 2.19 概念对齐（cull→project→radix sort→轻量光栅），
  作为**高端设备增强 + 算法基准台**，不承担产品功能主线。

---

## 五、明确不做

| 不做 | 原因 |
| --- | --- |
| 直接改 showcase 的 viewer26 引擎 | 用户明确：他人正在演进，必须先 fork（已建 `supersplat-viewer-vr` / `-next`） |
| 继续扩建自研 WebGPU 渲染器当主线 | 官方已覆盖，且要求 WebGPU，违背"大众可用" |
| 用"少下载"当首帧优化 | 实测首帧与字节无关（引擎启动占主导） |
| 运期注入 SPZ 解析器 | 官方 `addParser` 体系 + 无 `window.app` 句柄 ⇒ 改为**离线转换** |

---

## 六、产物索引

| 类型 | 路径 |
| --- | --- |
| 路线研判 | `docs/03-技术文档/技术路线研判-官方最新vs自研-WebGL2优先.md` |
| 升级影响评估 | `docs/03-技术文档/升级影响评估-viewer26到官方1.29.md` |
| 资产流水线 | `docs/03-技术文档/资产转换流水线-SPZ到SOG与流式LOD.md` |
| 灰度方案 | `docs/03-技术文档/showcase灰度方案-切换到viewer-next.md` |
| 方向一致性审计（九轮） | `docs/03-技术文档/方向一致性审计-产品路径vs实验路径.md` |
| next 基线 | `backend/static/supersplat-viewer-next/` |
| A/B 演示页 | `backend/static/_viewer_demo/index.html` |
| 转换脚本 | `src/web-frontend/scripts/convert-assets.mjs` |
| 门禁 | `src/web-frontend/scripts/probe-webgl2-only.mjs`（已入 `run-regression.mjs`，共 20 项） |
| 最新回归报告 | `src/web-frontend/test-artifacts/regression-1794384004781.md` |
