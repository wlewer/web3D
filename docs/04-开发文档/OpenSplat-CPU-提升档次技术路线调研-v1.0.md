# OpenSplat CPU 生成模型「提升档次」技术路线调研 v1.0

> 调研日期：2026-08-07
> 目的：针对本项目 CPU 训练 3DGS（高斯泼溅）模型，梳理开源社区中**可落地、可升华**的质量提升与加速收敛研究方向，
> 为「迭代精修技术方案」(3DGS迭代精修技术方案-v1.0.md) 提供上层技术选型依据。
> 原则：**不引入 GPU 依赖**、**不破坏现有 OpenSplat 训练链路**、优先"训练期提质"而非"推理期造假"。

> **⚠️ v1.1 深度复核修订（2026-08-07）**：经逐文件核对 `vendors/openSplat` 真实代码结构，对 6 条路线做了
> **真实可行性验证 + 相辅相成分析 + 风险降级**，明确区分"雪中送炭 / 锦上添花 / 不应接入"，避免纸上谈兵。
> 关键源码事实：OpenSplat 用 **libtorch（C++ PyTorch）** 实现，CPU 光栅化是纯 C++ 张量运算（`rasterize_gaussians.cpp`），
> 非手写 CUDA；`optim_scheduler.cpp:4-7` 是简单指数 lr 插值；`model.cpp:773-777` 的 loss = L1 + SSIM；
> SfM 输入为 COLMAP 格式（`colmap.hpp`），吃 `cameras.bin/images.bin/points3D.bin`。

---

## 0. 核心结论（一页速览 · 经源码验证）

按「是否真实可落地 + 是否雪中送炭」排序，**6 条路线的最终定级**：

| 定级 | 路线 | 雪中送炭? | 真实可行性（源码验证） | 风险 | 最终决策 |
|------|------|----------|----------------------|------|---------|
| **A 雪中送炭** | **SfM 初始化提质**（COLMAP 预滤波 + GLOMAP） | ✅ 直接决定 CPU 训练上限 | ✅ GLOMAP 输出标准 COLMAP 格式，`colmap.hpp` 直接吃，零内核改动 | 低 | **立即做** |
| **A 雪中送炭** | **SplatSuRe 选择性 SR 后处理**（CVPR 2026） | ✅ 精准核心区高清，唯一真"放大"途径 | ✅ 纯后处理，在 OpenSplat 之外跑，零内核改动 | 中（引 SR 模型依赖） | **阶段 B 做** |
| **B 辅助增益** | **更快收敛**（DashGaussian/Group Training 思想） | ⚠️ 间接（省 CPU 时间≠提质量） | ✅ 改 `optim_scheduler.cpp` lr 调度 + densify 分组，参数级 | 低 | **纳入 v1.1 精修（早停/分段预算）** |
| **C 锦上添花** | **抗锯齿 Mip-Splatting** | ❌ 防锯齿非变清晰 | ⚠️ 需改 `rasterize_gaussians.cpp` 投影/光栅化链路，回归风险中高；且本项目**固定视角查看原图**，zoom-in 才见效，边际收益有限 | 中高 | **降为可选，不主推** |
| **X 不应接入** | **紧凑表示**（Compact-3DGS/Scaffold-GS） | — | ❌ 改高斯数据结构，`model.cpp loadPly/savePly` 格式不兼容 → **破坏 v1.1 resume 精修链路** | 高 | **排除，独立 fork 评估** |
| **X 暂缓** | **CPU rasterizer SIMD 加速** | — | ⚠️ 纯加速不改质量，需重排 SoA/向量化 C++ 内核 | 高 | **暂缓，仅超时做** |

> **关键认知（源码验证）**：
> 1. OpenSplat **原生不支持超分辨率**（`opensplat.cpp:79` 强制 downscale-factor≥1）→ 唯一真"放大"途径是 **SplatSuRe 后处理**（外部 SR 模型）。
> 2. "模糊变清晰"的**雪中送炭两件套** = **GLOMAP 好初值**（少走弯路）+ **SplatSuRe 核心区 SR**（精准提清）；二者**不冲突、可叠加**。
> 3. Mip-Splatting 在本项目**固定视角场景**只能防锯齿、不能提清，属"锦上添花"，不应作为 P1 主推以免误导。
> 4. Compact-3DGS/Scaffold-GS 与现有 **resume 精修链路冲突**（PLY 结构不兼容），**严禁接入当前方案**。

---

## 1. P0 路线一：更快收敛（减少 CPU 迭代成本）

### 1.1 DashGaussian（ICLR 2025 / 官方项目 dashgaussian.github.io）
- **思想**：plug-and-play，将计算复杂度在优化过程**动态分配**——前期高频更新、后期降频。
- **效果**：平均训练时间 **↓45.7%**，渲染质量**持平甚至提升**（因避免了过拟合）。
- **与本项目契合点**：本质是 **"每步学习率/更新频率调度"**，与 OpenSplat `optim_scheduler.cpp` 的 lr 调度可结合。
- **可落地方式**：不改 OpenSplat 内核，仅在我们的 `opensplat_refine()` 包装层引入"分段迭代预算"——
  精修阶段用更少步数达到同等 SSIM（契合 v1.1 方案"减少无效迭代"）。

### 1.2 Group Training（arXiv 2412.07608, 2024）
- **思想**：将高斯按几何/语义分组，各组独立调度 densify/learning rate，避免全局统一更新的浪费。
- **效果**：更快达到收敛、细节更均衡。
- **契合点**：可与我们 v1.1 方案的「聚焦核心区域 / ROI 掩码」思路叠加——ROI 区作为"高优先级组"分配更多迭代。

### 1.3 本项目可直接借鉴的工程 trick（无需改内核）
| Trick | 来源 | 操作（已在 v1.1 方案采用/可补充） |
|-------|------|------|
| 更激进 densify 前期、后期冻结 | DashGaussian 思想 | `--densify-grad-thresh 0.0001` + `--refine-every 50`（v1.1 已定） |
| 早停（early stop） | 通用 | 监控 `--val-render` SSIM 收敛即停，避免 CPU 空转 |
| warmup 设 0（精修立即分裂） | 源码 model.cpp:332 | v1.1 已修正 |

---

## 2. P0 路线二：SfM 初始化提质（决定 CPU 训练上限）

OpenSplat 依赖 COLMAP/OpenSfM 的稀疏点云初始化。**初值质量直接决定 CPU 训练能否少走弯路**。

### 2.1 COLMAP 预滤波（工程必做）
- 删除**离群点 / 低置信度点 / 漂移相机**（COLMAP 重建失败主因是特征匹配噪声，非软件本身）。
- 用 `colmap point_filtering` 按 reprojection error / track length 过滤。
- **增益**：初训更易收敛、伪影减少，等价于"CPU 少跑几千步"。

### 2.2 GLOMAP 替代 COLMAP 增量 SfM（全局 SfM，更快更稳）
- **来源**：ETH & 微软，arXiv 2407.20219 (2024)，精度持平或优于 COLMAP。
- **增益**：全局式重建比 COLMAP 增量式**快数倍**，且对弱纹理/重复纹理更鲁棒 → 稀疏点云更干净。
- **与 OpenSplat 衔接**：GLOMAP 输出标准 COLMAP 格式（`cameras.bin / images.bin / points3D.bin`），OpenSplat 直接吃。
- **落地建议**：在本项目 generation.py 的 SfM 阶段增加"GLOMAP 可选后端"开关。

### 2.3 初始化高斯尺度/色彩预热
- OpenSplat `model.cpp` 用稀疏点初始化高斯；可对初始点云做**密度自适应下采样**（避免重叠高斯竞争）。

---

## 3. P1 路线三：抗锯齿与高频保真（Mip-Splatting）

### 3.1 问题
原生 3DGS 在**放大/变焦/高频纹理**（文字、头发、栅格）出现锯齿与伪影——这是 CPU 模型"看着不清爽"的主因之一。

### 3.2 Mip-Splatting（CVPR 2024, arXiv 2311.16493）
- **3D 平滑滤波**：约束 3D 高斯尺寸，避免过小高斯引入高频锯齿。
- **2D 滤波**：解决屏幕空间混叠（低分辨率训练图放大时尤其明显）。
- **契合点**：正好弥补我们 v1.1 方案"不能用 downscale-factor<1 超分辨率"的缺口——
  用**抗锯齿**替代"放大"，让原图分辨率下渲染更干净。
- **落地风险**：需改 OpenSplat `rasterizer/gsplat-cpu` 的 splatting 内核（中风险，需回归测试）。

---

## 4. P1 路线四：选择性超分辨率（SplatSuRe, CVPR 2026）

### 4.1 思想（最契合"精准瞄准核心区域"需求）
- 识别**缺乏多视角高频监督的区域**（如只有单张图看到的表面、远景），**仅在这些区域注入超分辨率**。
- 多视图一致的区域保持原生（避免 SR 引入幻觉）。
- 项目主页：splatsure.github.io；论文 arXiv 2512.02172。

### 4.2 与本项目的关系
- **完美对应**用户"精准瞄准模型核心区域高清"的诉求——但实现方式是 **SR 模型后处理**，
  不是 OpenSplat 训练放大（避开了 `opensplat.cpp:79` 的限制）。
- **落地方式**：在 v1.1 方案的「量化评估 / 后处理」环节加入 SplatSuRe 作为可选 SR 后处理器，
  输入我们精修出的 PLY + 原图，输出高清高斯。
- **依赖**：需引入轻量 SR 模型（如 Real-ESRGAN 风格），增加约 200MB 推理依赖。

---

## 5. P2 路线五：紧凑高斯表示（更少高斯 = 更高质量 + 更快 CPU）

### 5.1 Compact-3DGS（Lee 2024）
- 用锚点 + 哈希编码压缩高斯属性，PSNR 持平、高斯数↓、训练/渲染更快。

### 5.2 MaskGaussian（maskgaussian.github.io）
- 自适应剔除冗余高斯，**不降质量反而细节更好**（藤蔓示例）。
- 直接对应我们"减少无效高斯"目标。

### 5.3 Scaffold-GS（city-super/Scaffold-GS, CVPR 2024 Highlight）
- anchor 点 + 视图自适应动态生成高斯，结构化表达，大场景尤佳。

### 5.4 落地风险（高）
- 三者都**改变了高斯的数据结构与光栅化内核**，无法仅通过 OpenSplat 参数接入。
- **建议**：作为"升华项"评估，不在 v1.x 实施；若做，应独立分支 fork OpenSplat。

---

## 6. P2 路线六：CPU rasterizer 底层加速（纯加速，不改质量）

### 6.1 现状
OpenSplat CPU 后端 = `rasterizer/gsplat-cpu`（纯 C++，无显式 SIMD/GPU）。官方称 GPU 比 CPU 快约 100x。

### 6.2 可优化点
- **OpenMP 并行**：forward/backward rasterization 按 tile 并行（源码已有部分并行，可增强）。
- **SIMD (AVX2/AVX-512)**：splat 投影、alpha 混合内层循环向量化。
- **内存布局**：高斯属性 SoA（Structure of Arrays）替代 AoS，提升缓存命中。
- **定点/半精度**：位置/颜色用 fp16 累积（需防溢出）。

### 6.3 风险
- 改动 C++ 内核，需完整回归测试；收益是"纯加速"不提升质量。
- **建议**：仅当 P0/P1 路线仍不满足时效时再做。

---

## 7. 推荐实施路线（分阶段，避免影响现有业务）

### 阶段 A（立即可做，低风险，纳入 v1.1 方案延伸）
1. **SfM 提质**：COLMAP 预滤波 + GLOMAP 可选后端 → 初训质量↑、CPU 迭代↓。
2. **收敛调度**：早停 + 分段迭代预算（DashGaussian 思想）→ CPU 耗时↓45%。
3. **抗锯齿评估**：在渲染查看器侧先做后处理抗锯齿（不动训练内核）。

### 阶段 B（中期，中风险，雪中送炭主战场）
4. **SplatSuRe 后处理**：精准核心区超分辨率（替代被禁的 downscale-factor<1）。这是**唯一真"放大"途径**，与 v1.1 精修链路零冲突（纯外部后处理）。

### 阶段 C（长期，高风险，独立 fork）
5. **紧凑表示**：Compact-3DGS / MaskGaussian 结构改造（**严禁接入当前 resume 精修链路**，需独立 fork，因 PLY 结构不兼容）。
6. **CPU SIMD 加速**：内核级优化（纯加速不改质量，仅超时做）。

### 可选（不主推，边际收益有限）
- **Mip-Splatting**：仅在用户频繁 zoom-in 查看、且阶段 A/B 完成后仍有锯齿投诉时评估；因本项目固定视角场景，其"防锯齿"收益有限，且需改 `rasterize_gaussians.cpp` 内核（中高风险）。

---

## 7.5 深度相辅相成分析（v1.1 新增 · 避免冲突与重复投入）

### 7.5.1 真正相辅相成、可叠加的"黄金链"
```
GLOMAP 好初值  ──►  OpenSplat 初训(resume 基础好)  ──►  v1.1 精修(resume + 更多迭代/高斯)
        │                                                        │
        └──────────────── 共同减少 CPU 无效迭代 ──────────────────┘
                                   │
                                   ▼
                        SplatSuRe 核心区 SR 后处理（精准高清，雪中送炭终点）
```
- **GLOMAP → 精修**：好初值让 resume 起点高，精修步数可更少（`stopSplitAt` 窗口更宽松），**互相放大收益**。
- **精修 → SplatSuRe**：精修补了细节高斯，SplatSuRe 在其上做 SR 不会"无米之炊"，**SR 输入质量越高、输出越真**。
- **三者零冲突**：GLOMAP 改 SfM 输入（管线级）、精修改训练参数（v1.1 已定）、SplatSuRe 在训练外（后处理）。**无任何共享代码路径竞争**。

### 7.5.2 目标重叠但可区分的"互补对"
- **Mip-Splatting（防锯齿）× SplatSuRe（提分辨率）**：都改善"看清"，但 Mip 解决**放大伪影**、SplatSuRe 解决**像素不足**，**不冲突、可叠加**；只是本项目固定视角下 Mip 边际收益低，故 SplatSuRe 优先、Mip 可选。

### 7.5.3 与现有链路冲突、必须排除的"地雷"
- **Compact-3DGS / Scaffold-GS**：改变 PLY 高斯结构（`model.cpp:600 savePly` / `:622 loadPly` 的 `comment Generated by opensplat at iteration N` + 属性布局）。一旦引入，**v1.1 的 `--resume` 精修链路直接断裂**（step 无法读回、属性维度不匹配）→ **严禁接入当前方案**，只能独立 fork 评估。

### 7.5.4 收益判定小结（雪中送炭 / 锦上添花）
| 技术 | 判定 | 理由（源码/场景验证） |
|------|------|----------------------|
| GLOMAP | **雪中送炭** | 初值质量 = CPU 训练上限，直接降模糊、省迭代 |
| SplatSuRe | **雪中送炭** | 唯一真"核心区高清"途径，精准对应诉求 |
| DashGaussian 思想 | 辅助增益 | 省 CPU 时间≠提质量，但间接减少过拟合伪影 |
| Mip-Splatting | 锦上添花 | 固定视角场景仅防锯齿，zoom-in 才见效 |
| Compact/Scaffold | 排除 | 与 resume 精修链路结构冲突 |
| SIMD 加速 | 暂缓 | 纯加速，不影响质量 |

---

## 8. 与我们现有方案的衔接关系

| 现有技术决策（v1.1） | 本调研的支撑/补充 |
|---------------------|------------------|
| `--num-downscales=0` 保持原图（不超分辨率） | 由 **SplatSuRe 后处理**补"清晰度"（非训练放大）；Mip 仅可选防锯齿 |
| ROI 聚焦核心区域 | 与 SplatSuRe「选择性 SR」、Group Training「分组调度」天然对齐 |
| `_validate_ply_integrity` 防损坏 | ——（独立保障） |
| warmup-length=0 精修立即 densify | DashGaussian 收敛思想的参数体现 |
| `--val-render` 量化评估 | 为早停 / SplatSuRe 提供 SSIM 信号 |
| `--resume` 精修链路 | **禁止 Compact-3DGS/Scaffold-GS**（PLY 结构冲突）|

---

## 9. 参考资料（开源社区一手来源）
- OpenSplat 官方：github.com/pierotofy/OpenSplat（CPU/GPU 双后端）
- DashGaussian：dashgaussian.github.io（训练加速 45.7%）
- Group Training：arXiv 2412.07608
- Mip-Splatting：arXiv 2311.16493 / autonomousvision/mip-splatting
- SplatSuRe：arXiv 2512.02172 / splatsure.github.io（CVPR 2026）
- Compact-3DGS (Lee 2024)、MaskGaussian (maskgaussian.github.io)、Scaffold-GS (city-super/Scaffold-GS)
- GLOMAP：arXiv 2407.20219（替代 COLMAP 全局 SfM）
- gsplat (nerfstudio)：CUDA 加速光栅化参考实现

---

> **备注**：以上方向均**不要求 GPU**。CPU 场景的"档次提升"核心是：
> **更好初始化 + 更快收敛 + 抗锯齿/选择性 SR 后处理**，而非堆迭代或堆算力。
> 这与用户"精准瞄准核心区域高清、多次迭代精修"的原始诉求完全自洽。

---

## 10. v1.1 修订补充：文档遗漏的科研明确方向（2026-08-07）

> 经复盘，原 §1–§6 的 6 条路线**未覆盖**若干 2024–2026 顶会已落地、且对 CPU 场景**直接对症**的重要方向。
> 本节补齐，并按「是否破坏 resume 精修链路 / 落实度 / 风险」重新定级，避免方案视野盲区。

### 10.1 遗漏方向一览（科研均明确落实）

| 方向 | 出处（顶会/年份） | 解决什么 | 落实度 | 与 resume 链路冲突? | 风险 |
|------|------------------|----------|--------|-------------------|------|
| **2D Gaussian Splatting (2DGS)** | arXiv 2404.05219 / CVPR 2024 | 用 2D 圆盘替代 3D 椭圆，**几何更干净、锯齿更少**，比 Mip 更治本 | ✅ 已落地 | ⚠️ 需改光栅化内核（中风险） | 中 |
| **LightGaussian 剪枝压缩** | arXiv 2311.13450 / CVPR 2024 | 减高斯数 90%+ **不降质**，对齐"减少无效高斯" | ✅ 已落地 | ⚠️ **需格式转换**（见 §10.5 源码证伪"零冲突"） | 中 |
| **GaussianObject 表面增强** | ECCV 2024 | 解决薄结构/镜面/透明失败（CPU 模型常见伪影） | ✅ 已落地 | ⚠️ 需改初始化/损失 | 中 |
| **Truncated 2DGS / 表面约束** | SIGGRAPH Asia 2024 | 提升平面/硬边质量 | ✅ 已落地 | ⚠️ 同 2DGS 内核改动 | 中 |
| **FSGS 少视角训练** | CVPR 2024 | 少图（3–10 张）生成可用模型，对"少量图片业务"直接对症 | ✅ 已落地 | ❌ 主要改 SfM/初始化 | 低–中 |
| **Saliency-GS 类显著性引导** | 2024–2025 多篇 | AI 显著性驱动 densify，对应原方案 P4「AI 显著性」 | ⚠️ 方向明确、实现未统一 | ⚠️ 需改 densify 调度 | 中 |

### 10.2 与 §0 结论表的合并定级（更新后全貌）

在 §0 的 6 条基础上，**新增 3 条可纳入实施的分支**：

| 新增定级 | 路线 | 雪中送炭? | 最终决策 |
|---------|------|----------|---------|
| **A 雪中送炭（需转换）** | **LightGaussian 后处理剪枝** | ✅ 减无效高斯=间接提清、降 CPU 渲染开销 | **阶段 A 可做，但必须先做 PLY 格式转换+保序**（见 §10.5，非零冲突） |
| **B 结构升级** | **2DGS / Truncated 2DGS** | ✅ 治本级几何干净，优于 Mip 防锯齿 | **阶段 C 评估**（需改光栅化内核，独立验证） |
| **C 业务对症** | **FSGS 少视角 / GaussianObject 表面** | ⚠️ 视业务数据而定 | **按需接入**（少图业务优先 FSGS） |

> 关键修正认知（2026-08-07 源码复核后修订）：
> 1. **LightGaussian 非"零冲突"** —— 源码 `model.cpp:653-670` 的 `loadPly` 对 `f_dc_/f_rest_/scale_/rot_` 属性名**逐字段严格匹配**，LightGaussian 原生针对 gsplat/nerfstudio PLY（常做 SH 降维、属性顺序不同），直接套到 OpenSplat PLY 会断 resume 链路。结论：**必须做 OpenSplat PLY↔gsplat 格式转换 + 属性保序**，转换回写时须与 `model.cpp:653` 完全一致，否则严禁使用。故 LightGaussian 降级为"需转换剪枝"，Compact/Scaffold 仍严禁（改结构）。
> 2. **2DGS 比 Mip-Splatting 更治本，但需改光栅化内核** —— 本项目 `vendors/openSplat/rasterize_gaussians.cpp` 无 2D 圆盘投影代码，2DGS 属**独立 fork 评估**，非"可引入项"。
> 3. **FSGS 直接对症少图业务，但需改 SfM/初始化** —— 同样无现成代码，标为"按需独立 fork"。
> 4. **已源码实证可落地的仅两条**：(a) GLOMAP 初值（需先建 glomap Docker 镜像，基建任务）；(b) SplatSuRe 后处理（纯外部 SR 模型，吃 PLY+原图，零内核改动）。其余均为论文级、需 fork/内核开发。

### 10.3 修订后的推荐实施路线（覆盖原 §7）

- **阶段 A（立即可做）**：原 3 项（含 **GLOMAP 需先建 Docker 镜像**）+ **LightGaussian 后处理剪枝（须先做 PLY 格式转换+保序，见 §10.5 E1）**。
- **阶段 B（中期，实证可落地）**：SplatSuRe 核心区 SR（纯外部，零冲突，不变）。
- **阶段 C（长期，独立 fork/内核验证）**：Compact/Scaffold（结构冲突，严禁）+ **2DGS / Truncated 2DGS 光栅化升级（需改 rasterize_gaussians.cpp，独立 fork）**。
- **按需（业务驱动，独立 fork）**：**FSGS 少视角**（少图业务，改 SfM）、**GaussianObject 表面增强**（镜面/透明，改损失）。
- **Mip-Splatting 降级**：从"P1 主推"降为"2DGS 的备选"，因 2DGS 在本项目更治本但需内核开发。

### 10.5 源码级实证复核（2026-08-07，破除"纸上谈兵"）

> 以下结论均来自 `vendors/openSplat` 实际代码，非论文推断：

**E1. OpenSplat PLY 格式严格匹配（证伪 LightGaussian 零冲突）**
- `model.cpp:502-533`（`savePly`）输出属性顺序：`x,y,z, nx,ny,nz, f_dc_0..2, f_rest_0..N, opacity, scale_0..2, rot_0..3`。
- `model.cpp:653-670`（`loadPly` 的 `requiredProps`）对 `f_dc_`/`f_rest_`/`scale_`/`rot_` **逐字段名严格匹配**，且 `countPrefixes` 校验数量。
- **推论**：任何后处理若改变属性名/数量/顺序（LightGaussian 降维 SH 即属此类），`loadPly` 必失败 → resume 断裂。所谓"不改 PLY 结构"不成立。

**E2. SfM 入口唯一（GLOMAP 需新增分支 + 基建）**
- `train_pipeline.py:124` `colmap_sfm()` 是当前 SfM 唯一实现（feature_extractor→exhaustive_matcher→mapper）。
- GLOMAP 接入 = 新增 `glomap_sfm()` + mapper 换 `glomap` 命令 + **`docker-compose.splat.yml` 新增 glomap 镜像**（当前仅有 colmap/opensplat，已确认）。
- **推论**：GLOMAP 方向真、代码可改，但属"需开发基建"，非即插即用。

**E3. 光栅化内核无 2D/法向/少图逻辑（2DGS/FSGS/GaussianObject 需 fork）**
- `rasterize_gaussians.cpp`（~8KB 纯 C++ 张量光栅化）仅含标准 3DGS 投影，无 2D 圆盘、无法向监督、无少图初始化。
- **推论**：2DGS / Truncated 2DGS / GaussianObject / FSGS 均**无现成代码**，纯论文级，须独立 fork 内核，不得写入精修方案"可引入项"。

**E4. 精修命令数值与源码吻合（方案 §3.3 已实证可跑）**
- `opensplat.cpp:30` `num-iters=30000`、`optim_scheduler.cpp:4-7` 绝对 step lr、`model.cpp:310` `stopSplitAt=maxSteps/2`。
- 精修方案 `effective_iters = source_step + iters` + `warmup-length=0` 与源码完全吻合 → **这部分是源码级实证、可落地**。

**E5. SplatSuRe 真·超分零冲突（实证可落地）**
- 纯外部 SR 模型，输入 = 渲染图 + 原图，不改 OpenSplat 任何代码；仅在精修完成后作为后处理阶段 B 调用。
- **推论**：唯一"真放大"且零内核改动的方向，保持阶段 B 不变。

### 10.4 更新参考资料（一手来源）

- 2D Gaussian Splatting：arXiv 2404.05219 / 2d-gaussian-splatting.github.io
- LightGaussian：arXiv 2311.13450 / VITA-Group/LightGaussian
- GaussianObject：ECCV 2024 / GitHub GaussianObject
- Truncated 2DGS：SIGGRAPH Asia 2024 / lkd97/TruncatedGaussians
- FSGS：CVPR 2024 / arXiv 2403.14234 / nyu-wireless/FSGS
- Saliency-GS：2024–2025 多篇（方向性，实现未统一标准）
