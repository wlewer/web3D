# 4DGS 真正达标技术改造方案 v1.0

> 日期：2026-12-03
> 范围：`orbit-capture` 4D 录制 → 4D 数据集 → 4D 训练 → 逐帧 PLY 交付 → `/submit`
> 适用范围：本文件只覆盖 **canonical 4DGS** 专项。若目标是“逐帧静态 3DGS 播放成 4D 序列”，按 `docs/09-规范标准/逐帧3DGS-4D序列-实施方案-v1.0.md` 执行，不需要 24GB GPU。
> 状态：**Stage 1：1 个片段结构/alpha 通过但录制等级仍为 T0（取景 96.6%<99%），0 个 T1/T2；Stage 2 训练仍被 4GB GPU 阻塞**。按本方案的门禁逐阶段验证后再执行。

## 0. 一页结论

1. **要求不是“把 4 个静态切片拼起来”**：真正的 4DGS 必须是同一套 canonical 高斯在时间轴上的形变，交付物必须来自同一个 4D 模型。
2. **当前系统不达标**：现有 4D 录制是“多机位 × 10 个时刻”的静态时刻包，训练是每个时刻独立的 OpenSplat 3DGS；不是 4D，也没有逐帧 PLY。
3. **训练输入与上传交付是两套口径**：
   - 训练输入：8s 可以用 193 帧图像（24fps）；
   - 当前 `/submit`：只收逐帧 PLY，正式 ≥12 帧，常规 24–48；2s@24=49、4s@24=97；8s 交付 48/96；193 个 PLY 约 7.7GB，超过 4GB 上限，当前不走上传。
4. **首批目标必须是 1 个动作、25/49 帧**，不是 8s/193。先打通 2s@24fps、24 机位、1176 帧采集 → 同一个 4D 模型 → 49 个 PLY → 上传预览，再扩到 8s。
5. **当前最关键阻塞**：480 帧硬上限、无 24fps、无前景 mask、训练框架不是 4D、没有逐帧导出器。
6. **行业依据**：多机位 + 同步 + mask + 标定 + canonical 4D + 逐帧导出是 Open4DGS/4DGaussians 的实际做法；但“8s@24 的 193 帧训练输入 / 24–48 帧上传 / 4GB 上限”是本项目交付契约，不是统一行业标准；“17k 迭代”也只是 4DGaussians 的候选配置，不是硬契约。

## 1. 依据与口径来源

### 1.1 三份规范

1. `4DGS录制抽帧训练与交付规范-v1.0(2).md`
   - 一个动作一个文件夹；`time_00000.ply` 连续命名。
   - 所有帧点数、点序、SH 列数一致；同一世界坐标；无 NaN/Inf。
   - 正式 ≥12 帧；常规 24–48；2s@24=49、4s@24=97；8s@24=193 只做训练/全量，当前上传用 48/96。
   - 上传限制：单文件 ≤1GB、PLY 总量 ≤4GB、帧数 ≤2000。
   - 训练输入图像/位姿/mask 与交付 PLY 是两份文件。
2. `供应商4DGS现状对照与交付修正-v1.0.md`
   - 当前 480 帧、10fps、无 24fps，拍不出 8s@24。
   - 现有 BrainStem 4 切片是独立 OpenSplat 快照，不能当 4D。
   - 193 个 PLY ≈7.7GB，超 4GB；8s 交 96 帧时有效 fps=11.875，交 48 帧时=5.875。
   - 首个可验收样例：2s、24fps、49 帧、24 机位、同一 4D 模型、canonical 固定点。
3. `4DGS供应商交付执行单-v1.0.md`
   - 当前 `/submit` 只支持模式 B（逐帧 3DGS PLY）；模式 A（4DV `.c.ply` 原生分段）需要单独导入器。
   - 首批只交 1 个动作 25/49 帧；点 100k–160k、SH3；禁止 4 个静态切片冒充 4D。

### 1.2 内部现有规范

- `src/web-frontend/src/admin/modules/hongyang/orbit-capture/TRAINING-DATA-SPEC.md`
  - 默认 24 台/4 层/1080p/10fps/2s/480 帧，等级 **T1**，不是 T2。
  - T2：24–60 台、≥4 层、1080p–4K、15–30fps、5–10s、≥1800 帧。
  - 480 帧下：24 台@10fps 最长 2s；24 台@30fps 最长 0.67s。
  - 当前 4D 录制已输出 `images/cam_XX/`、`poses/cam_XX.txt`、`times.txt`、`sparse/0/`、`transforms_train.json`、`metadata.json`、`manifest.json`、`quality_report.json`，是很好的训练前素材基础。

### 1.3 行业实现（2026-12-03 官方 README 核对）

| 来源 | 核对要点 | 对我们的含义 |
|---|---|---|
| [Open4DGS-Core](https://github.com/ASU-NEM-Labs/open4dgs-core) | 多机位同步采集、COLMAP 对齐、RoMa/MEMFOF 初始化、BgMatting V2/SAM2 mask、逐帧 PLY 导出 `trigs-export-plys`；示例 27/45 台；MIT（Core） | “多机位 + mask + 标定 + 逐帧 PLY”是实际工程做法 |
| [Open4DGS-Trigs](https://github.com/ASU-NEM-Labs/open4dgs-trigs) | **固定 canonical 集合**，不靠逐帧独立训练；默认 **30,000 步**；RTX 3090 24GB；**WSL2 未验证**；训练器 **AGPL-3.0**；初始研究版 | 适合长序列，但许可证/环境/成熟度需评审；17k 不是官方默认 |
| [4DGaussians](https://github.com/hustvl/4DGaussians) | canonical + 变形网络；多视角/COLMAP；`export_perframe_3DGS.py` 逐时间点导出；D-NeRF 约 8 分钟、HyperNeRF 约 30 分钟 | 2s 级样片可用它先跑通，帧数/显存按实际测 |
| [Instant4D](https://github.com/Zhanpeng1202/Instant4D) | 官方实现基于单目视频 + Mega-SAM/SLAM；README 未给出 24 机位阵列支持，也未给出“5s/8min、显存-69%”的官方参数 | **不适合作为我们 24 机位阵列的首选**；不要按供应商文档把它当多机位方案 |
| 内部 TRAINING-DATA-SPEC | N3DV 18–21、ENeRF 18、MobileStage 24、DNA 60 台；主流 30fps、5–10s | 24 台是合理产品默认；8s 属于 T2 而非当前 T1 |

**市场结论**：
- “多机位同步 + 前景 mask + 标定/COLMAP + canonical 4D + 时间采样导出”确实是市面 4DGS 的做法，方向正确。
- “8s=193 帧只做训练、上传只收 24–48/最多 96 个 PLY”是 web4D 的**交付工程约束**，不是行业统一标准。
- “17k 迭代”不是行业统一值：Open4DGS 默认 30k，4DGaussians 按数据集配置；应以框架收敛/验收质量为准。
- Instant4D 是单目路线，不能直接套用到我们的 24 机位阵列。

## 2. 现有 4D 录制代码与参数审计

### 2.1 UI 默认与硬限制

| 项 | 现状 | 代码位置 |
|---|---|---|
| 默认机位 | 24 台 dome，4 层，-15°~60° | `core/rig.ts:462` `defaultRig`；`FULL_DOME_PRESET` |
| 机位档 | 12/16/24/32/48 | `core/rig.ts:87` `RIG_COUNT_OPTIONS` |
| 时长档 | 2/4/8s | `core/rig.ts:88` `RIG_DURATION_OPTIONS` |
| 帧率档 | 10/15/30fps，**无 24** | `core/rig.ts:90` `RIG_TIMELINE_FPS_OPTIONS` |
| 默认时长/帧率 | 2s / 10fps → 20 时刻 | `core/rig.ts:462` |
| 单次硬上限 | **480 帧 = 机位 × 时刻** | `core/rig.ts:110` `RIG_MAX_FRAMES` |
| 超限处理 | 只截断时刻，UI 提示；机位不动 | `rigMomentPlan` `core/rig.ts:337` |
| 4D 推荐 | 24 台 / 4 层 / 10fps | `core/framingPreset.ts:127` |
| 分辨率 | 1920×1080 | 录制输出 |
| 同步 | virtual（同一引擎时钟） | `RigSettings.sync` |
| 透明/mask | 仅 `opts.transparent && PNG` 时 `has_alpha_mask=true` | `core/zip.ts:326/620` |
| 实际素材 | 默认 `has_alpha_mask=false` | BrainStem/Robot 实包 metadata |

**480 帧下的真实能力**：
- 24 台 × 20 时刻 = 480；10fps → 2s；15fps → 1.33s；30fps → 0.67s。
- 24 台 × 8s × 24fps = 4,632 帧，是上限的 **9.65 倍**。
- 24 台 × 2s × 24fps = 1,176 帧，是上限的 **2.45 倍**（P0 首批目标）。
- 目前 “8s” 只存在于 UI 配置，实际被截断；不能用重复尾帧补时长。

### 2.2 现有 4D ZIP 的格式（优点）

`core/zip.ts:514` `buildRigDatasetZip` 已经输出：

```text
images/cam_XX/0MMMMM.png    # 逐时刻帧
poses/cam_XX.txt            # 每帧 timestamp + world->camera
times.txt                   # 秒级时刻表
sparse/0/                   # 已知位姿的 COLMAP 文本（points3D 为空）
transforms_train.json       # camera->world + 归一化 time
metadata.json               # rig / motion / actors / frames / training_grade
manifest.json               # clip / rig / training_grade / split
quality_report.json         # 覆盖/触边/模糊/亮度/合格率
README.txt                  # 范围、等级、目录说明
```

结论：**训练前素材结构已经接近 4D 数据集要求**，缺的是帧数/帧率/真实时长/mask 与后续 4D 训练。

### 2.3 现有训练与交付

| 项 | 现状 | 证据 |
|---|---|---|
| 训练框架 | OpenSplat 静态 3DGS | `scripts/import_4d_moments.py` 按 moment 拆会话；`scripts/native_cpu_train.sh` |
| 训练输入 | 每个 moment 的 24/48 帧 | 导入脚本 `--moments 0,4,8,9` 等 |
| 迭代 | 1500 步 | metadata `params.final_step` |
| 每版本产物 | 4 个独立 PLY + meta + 海报 | BrainStem S06 包 |
| 点数 | 159,949 / 151,296 / 156,446 / 160,114 | S06 四片实测 |
| 是否 4D | 否；每时刻独立训练，无 canonical 形变 | 代码路径 |
| 逐帧 PLY | 无 `time_00000.ply` 序列 | 包清单 |
| 当前等级 | T1/T0 视实际运动；不是 T2，更不是 4D 交付 | 内部 TRAINING-DATA-SPEC |

**为什么现有 4 片不能当 4D**：
1. 不同 run、不同点数，`sequence_fit.py` 无法建立第 i 个点的跨帧对应；
2. 没有时间形变，只有 4 个静态快照；
3. 文件名以 hash 结尾，既不是 `time_00000.ply`，排序也会把 hash 当帧号；
4. 点数不一致直接违反交付契约（N 必须相同）。

## 3. 目标契约（两层）与差距

### 3.1 训练输入契约（不是上传契约）

| 项 | 首批 P0 | 8s 全量（后置） |
|---|---|---|
| 动作 | 1 个连续动作，2s 实际时长 | 1 个连续动作，8s 实际时长 |
| 机位 | 24 台，4 层，固定 | 24 台，固定 |
| 帧率 | **24fps** | 24fps（或 30fps） |
| 帧数 | 2s → **49 时刻**（端点含） | 8s → **193 时刻** |
| 总帧 | 24×49=**1176** | 24×193=**4632** |
| 分辨率 | 1920×1080 | 1920×1080（可选 4K） |
| 同步 | virtual=0；真实需 ≤1 帧 | 同左 |
| mask | 必须产出（alpha 或 SAM2/BgMatting） | 同左 |
| 位姿 | 固定、同一世界坐标 | 同左 |
| 时长 | 必须等于实际动作，不得尾帧填充 | 同左 |

### 3.2 交付契约（当前 `/submit` 模式 B）

| 项 | 2s 样片 | 8s 动作 |
|---|---|---|
| PLY 帧数 | 49（1s 为 25） | 48 或 96（193 当前不上传） |
| 有效 fps | 24 | 96 帧→11.875；48 帧→5.875 |
| 点数 | 100k–160k，所有帧相同 | 同左 |
| SH | 3 阶（48 列），所有帧一致 | 同左 |
| 点序 | 同一 canonical 点身份 | 同左 |
| 命名 | `time_00000.ply` 连续 | 同左 |
| 体积 | 49 帧≈1.95GB（160k 点） | 96≈3.81GB；48≈1.9GB；193≈7.66GB（超 4GB） |
| 其他 | 单文件≤1GB、总量≤4GB、delivery.json | 同左 |

### 3.3 差距矩阵

| 要求 | 现状 | 差距 | 优先级 |
|---|---|---|---|
| 24fps | 10/15/30，无 24 | 新增 24fps 档与 UI | P0 |
| 2s@24=49 时刻 | 10 时刻/1s | 帧率 + 帧上限 + 真实时长 | P0 |
| 8s@24=193 | 480 帧截断 | 上限提升 9.65×/流式写盘 | P2 |
| 24 机位 | 24/48 可选 | 达标 | — |
| 虚拟同步 | virtual=0 | 达标（真实相机另说） | — |
| 前景 mask | 默认 alpha=false | 透明渲染或 SAM2/BgMatting | P0 |
| 同一世界坐标/位姿 | 虚拟已知位姿 | 达标；需转 COLMAP/框架格式 | — |
| 4D 框架 | OpenSplat 静态 3DGS | 选 4DGaussians/Open4DGS | P1 |
| canonical 固定点 | 无 | 训练框架必须保证 | P1 |
| 逐帧 PLY | 4 个独立切片 | 新导出器 + 49/96/193 帧 | P1/P2 |
| N/点序/SH 一致 | 点数已不一致 | 同一模型导出 + 校验 | P1 |
| 命名/时长/delivery.json | hash 后缀、无 | 新交付目录契约 | P1 |
| 193 上传 | — | 4GB 限制；先 49/96 | P2 |

### 3.4 规范中的几个“需要纠正”的点

| 说法 | 核对结果 | 方案口径 |
|---|---|---|
| 8s@24=193 帧是交付量 | 算术对，但 193×40MB≈7.7GB，超 4GB | 193 只做训练/本地全量；上传用 48/96 |
| 17k 迭代是硬要求 | Open4DGS 默认 30k；4DGaussians 按配置 | 以框架收敛和验收为准，不写死 17k |
| Instant4D 适合长序列多机位 | 官方实现是单目视频+SLAM；未声明 24 机位支持 | 不作为 24 机位主方案 |
| 前景 mask 是上传字段 | `/submit` 不读 mask | 作为训练质量项，不参与上传门禁 |
| 必须 COLMAP | 虚拟相机位姿已知且一致 | 虚拟采集可转 COLMAP/框架格式；真实棚拍才需实跑 COLMAP |
| 4 个 PLY 可以当 4D | 不同 run/点数不同/无点身份 | 明确禁止；只能列为 4 个静态 3D 资产 |

## 4. 技术变更设计

### 4.1 录制侧（P0）

#### A. 帧率与时间轴

- `core/rig.ts`：
  - `RIG_TIMELINE_FPS_OPTIONS` 增加 `24`（保留 10/15/30）。
  - `defaultRig` 在 4D 模式建议默认 24fps（或保留 10 但 UI 明确“交付目标 24”）。
  - 新增 `RIG_MAX_FRAMES` 可配置（按模式/硬件），不再全局写死 480；4D 长序列走配置/后端。
- `core/extractor.ts` `runRigCapture`：
  - 当前“时刻外层、机位内层”的顺序正确，保留。
  - 将 `times` 从 10 个时刻扩展到 `duration*fps+1`（2s@24=49；8s@24=193）。
  - 每个时刻 `seekMotion(t)` 后拍 24 台；保证同一时刻严格对齐。
  - 取消/截断必须显式报错/提示，不允许“配置 8s 实际 2s”静默交付。
- `momentTimes` 保持秒级时间；`times.txt` 记录 49/193 个时间点。

#### B. 480 帧上限与内存

- 当前 480 是浏览器内存 + JSZip 峰值保护；P0 目标 1,176 帧（2s@24），P2 目标 4,632 帧（8s@24）。
- 方案：
  1. 分块渲染/分块写盘：每 24 帧（一个时刻）即写入 ZIP 分卷或 OPFS/磁盘，不在内存累积 480/4632 个 Blob。
  2. ZIP 使用 `STORE`（PNG 已压缩），按时刻分卷：`part_00000.zip …`，或最终流式合并。
  3. 缩略图/质检只保留抽样，不保留全量 bitmap。
  4. 前端显示预计帧数、磁盘、耗时；超过配置上限直接提示。
- P0 只要求 1,176 帧；**8s 4,632 帧在 P0 验证后再开**，避免一次性改造过大。

#### C. 真实时长与尾帧

- 时长必须等于实际动作时长；当前 `capturedSec = moments/fps`，但配置 `durationSec` 可能更大。
- 训练包 `metadata.motion.clip_playback` 已标记 `hold_last_pose`；交付前必须拒收“1s 动画复制尾帧当 2s/8s”。
- 8s 需要源动画本身 ≥8s（如 BrainStem 34.88s 可取 8s 段）；RobotExpressive 动作 <3.4s，不能直接做 8s，需另选长动作或明确循环策略（循环不属于训练魔法）。

#### D. 前景 mask

- 虚拟渲染优先：开启透明 PNG，`metadata.camera.has_alpha_mask=true`，同时输出 `masks/`（从 alpha 二值化）供训练器使用。
- 非透明渲染：接入 SAM2/BgMatting（Open4DGS 官方路径），输出 `foregrounds/` 或 `masks/`。
- mask 不是 `/submit` 字段，但 4D 训练必须用它降低无效高斯；不作为上传门禁。
- `core/zip.ts` 当前只在 `transparent && PNG` 时标记 `has_alpha_mask`；需把 mask 目录/alpha 作为明确契约，不能只写 flag。

#### E. 元数据与验收字段

新增/固定：
- `frame_count`、`capture_fps`、`delivery_fps`、`duration_actual`、`times.txt`。
- `rig.camera_count=24`、`sync=virtual`、`world_coordinate=Y-up,m`。
- `training_grade`：T2 要求 15–30fps、5–10s、≥1800 帧（按机位×fps×时长）。
- `mask.mode=alpha|sam2|bgmv2`、`mask.has_masks=true`。
- `delivery_target=2s49|8s96|8s48`。

### 4.2 数据集适配（P0/P1）

现有 ZIP 的 `images/cam_XX/*.png + poses + times + sparse + transforms_train` 可保留；新增适配层：

1. **Open4DGS/4DGaussians 输入**：COLMAP `sparse/0` + images；mask 目录；`frame_timestamps.json` 或 `times.txt`。
2. **已知位姿路径**：虚拟采集无需实跑 COLMAP，直接写 COLMAP 文本/`transforms_train`；同一世界坐标。
3. **命名**：训练输入可用 `images/cam_XX/00000.png`；与交付 PLY 的 `time_00000.ply` 明确分开。
4. **校验**：每时刻 24 台齐全、时间戳单调、无缺帧；缺一帧剔除整个时刻。

### 4.3 训练侧（P1）

#### 框架选择（待 50 帧试训 A/B 决定）

| 方案 | 适用 | 风险 | 备注 |
|---|---|---|---|
| **4DGaussians** | 2s/49 帧首批；canonical+变形；有 `export_perframe_3DGS.py` | 长序列 OOM；需 COLMAP | 成熟度高，建议首批 |
| **Open4DGS-Trigs** | 8s 长序列；固定 canonical、temporal chunks | **AGPL-3.0**；初始研究版；WSL2 未验证；RTX3090 24GB | 长序列候选，需法务/环境评审 |
| Instant4D | 单目视频快速验证 | 官方为单目 SLAM，不是 24 机位阵列 | 不作为主方案 |
| 现有 OpenSplat | 3D 静态动作包 | 非 4D | 保留 3D 业务，不混称 4D |

**决策规则**：
1. 先用 4DGaussians 跑 2s/49 帧/24 机位样片；如果显存/质量通过，先交付模式 B。
2. 同时用 Open4DGS 跑 50 帧试训（如环境允许）；对比 PSNR/SSIM、显存、耗时、点身份稳定性。
3. 8s 只选通过试训且 license/环境可接受的框架。

#### 训练配置

- canonical 固定点：训练框架保证点数不变，形变只作用于同一组点；禁止逐帧 densify/裁剪/重排。
- 迭代：以框架默认为起点（Open4DGS 30k；4DGaussians 按其 config），不做“17k 硬编码”。
- 先 50 帧试训，记录：显存峰值、单步耗时、PSNR/SSIM、时间一致性。
- 全量 49/193 帧；留出相机（1–2 台）与时间片段做 holdout。
- 导出：`trigs-export-plys --n-frames <N> --fps <fps>`（Open4DGS）或 `export_perframe_3DGS.py`（4DGaussians）。

### 4.4 导出与交付（P1/P2）

1. 从**同一个 4D checkpoint** 按时间步导出 PLY；固定点数、点序、SH。
2. 命名：`time_00000.ply … time_00048.ply`（2s@24）；禁止 hash/版本后缀。
3. `delivery.json`：work/action/fps/capture_fps/frames/duration/points/sh_degree/coordinate_system/training/fixed_identity/export_script_version。
4. 契约校验：
   - N 一致；
   - 属性/SH 列数一致；
   - 无 NaN/Inf；
   - 命名连续、时长=(N−1)/fps；
   - 单文件≤1GB、总量≤4GB；
   - 点序：无法从 PLY 头证明，导出器必须记录 canonical point ID hash/日志，人工抽查。
5. 8s：训练 193 帧；交付 96（fps=11.875）或 48（fps=5.875）；193 只走本地/流式，当前不上传。
6. 包名与 UI 明确区分：
   - `3D动作包`（现有 4/16 PLY）≠ `4D逐帧包`（time_*.ply）。

### 4.5 UI/队列/治理

- 4D 录制页：新增 24fps；显示 `帧数=机位×时刻`、预计体积、预计耗时；8s 未解锁时禁用/警告。
- 训练页：新增 4D 任务类型（与 3D OpenSplat 分开）；显示 canonical/iterate/GPU/预计时长。
- 交付页：按模式 B 校验；4D 包只收 `time_*.ply`；拒绝 4 切片包、hash 后缀、混合版本。
- 版本/台账：录制版本、训练 checkpoint、导出脚本版本、delivery.json 同链追溯。

### 4.6 代码变更清单（执行阶段）

| 模块/文件 | 现状 | 需要改动 | 对应阶段 |
|---|---|---|---|
| `core/rig.ts` | 24/4/10fps/2s；480 上限；无 24fps | 增 24fps；帧预算可配；默认 4D 目标 24fps | P0 |
| `core/framingPreset.ts` | 4D 推荐 24/4/10fps | 推荐值按 24fps/交付目标调整 | P0 |
| `core/extractor.ts` | `runRigCapture` 时刻×机位；内存持有帧 | 扩展 times 到 49/193；分块写盘；真实时长；取消/错误显式 | P0/P2 |
| `core/zip.ts` | 已输出 images/poses/times/sparse/transforms/metadata | mask 目录/alpha 契约；帧数/实际时长字段；分卷 ZIP | P0 |
| `OrbitCapturePage.tsx` | 480 帧计划；2/4/8s；10/15/30fps | 24fps、1176/4632 计划、体积/耗时提示、8s 门禁 | P0/P2 |
| `core/trainingGrade.ts` | T2 15–30fps/5–10s；T1 10–15fps/2–4s | 24fps 归 T2；有效运动/真实时长；4D 交付等级 | P0 |
| `scripts/import_4d_moments.py` | 按 moment 拆独立会话 | 新增 `import_4d_sequence.py`（整段连续时间轴），保留旧 3D 路径 | P1 |
| 训练后端/队列 | OpenSplat 静态 3DGS | 新增 4D 任务类型/框架适配/checkpoint/GPU 队列 | P1 |
| 导出模块 | 每版本 4 个静态 PLY | `export_4d_perframe`：49/96/193 帧、固定 N/点序/SH | P1/P2 |
| 交付/UI | 训练包=4 PLY；无 4D 包 | 3D 包与 4D 逐帧包分离；`delivery.json`；契约校验 | P1 |
| 校验工具 | 无本地 4D 契约 | `check_4d_capture.py`、`check_4d_delivery.py` | P0/P1 |
| 文档 | `TRAINING-DATA-SPEC` 基于 480 帧 | 更新 24fps/1176/4632/上传 49/96 口径 | P0 |

## 5. 分阶段执行计划与门禁

> 原则：**不一步上 8s/193**。每个阶段先产出可验证样片，再进入下一阶段；任一 Gate 红灯停止，不靠调参掩盖。

### Stage 0：方案锁定（本文件）

- 产出：三份规范对照、当前代码审计、差距矩阵、目标契约。
- 验证：内部 TRAINING-DATA-SPEC 与官方 README 交叉核对；当前 ZIP/PLY 实包复核。
- Gate 0：产品/训练/录制三方确认“2s@24=49 为首批，8s 后置；193 不上传”。
- 不通过则不改代码。

### Stage 1（P0）：录制 2s@24 / 24 机位 / 49 时刻

目标：先证明“拍得出来、对得齐、mask 可用”。

- 代码：24fps、帧预算 1176、流式/分卷、真实 2s、mask、metadata。
- 样片：**1 个动作**，24 台×49=1176 帧，1080p，24fps，mask=true。
- 验证：
  - 每时刻 24 台齐全；times 0–2s 步长 1/24；无重复/缺失；
  - 帧数 1176；目录/元数据与 README 一致；
  - 抽检 5 个时刻的 mask 边缘；
  - 记录渲染耗时、峰值内存、磁盘占用。
- Gate 1：1176 帧全部通过 + 人工抽检；未过则只修采集，不进入训练。
- 预期：耗时较当前 480 帧放大 2.45×，约 8–12 分钟（需实测）；原始约 0.4–0.6GB（按压缩率）。

### Stage 2（P1）：50 帧/49 帧 4D 训练试训

目标：证明“同一个 canonical 4D 模型”能训练并导出。

- 先做 **50 帧子序列**（约 2s 的连续帧）试训，测显存/耗时；再全量 49 时刻。
- **时间基准检查**：`times.txt` 是源片段绝对秒（P0 为 2.0–4.0），`transforms_train.json.time` 已归一化 0..1；接入框架前确认它期望哪一种，必要时统一减 `start_sec`，禁止一半绝对、一半相对。
- 候选 A：4DGaussians（成熟、有逐帧导出）；候选 B：Open4DGS（长序列、AGPL、研究版）。
- 验证：
  - PSNR/SSIM（留出相机 + 时间片段）；
  - 时间连续性（t=0/25/50/75/100% 截图，无跳变/闪烁）；
  - checkpoint 中 canonical 点数固定；
  - 显存峰值、训练耗时。
- Gate 2：50 帧试训通过，才允许全量 49；不通过禁止进入交付。

### Stage 3（P2）：49 个逐帧 PLY 交付与上传

目标：打通模式 B 首个可验收样片。

- 从同一 4D 模型导出 `time_00000.ply … time_00048.ply`。
- 校验：N 一致、属性/SH 一致、无 NaN/Inf、命名连续、duration=2.0、总大小 ≤4GB。
- **已知门禁缺口**：`check_4d_delivery.py` 只校验 N/SH/NaN/命名/delivery.json，**不校验 canonical 点序**；点数相同但点被重排仍会通过。Stage 3 必须补跨帧逐点连续性（最近邻/位移分布）检查，否则不得宣称“点序一致”。
- 上传 `/submit`，构建、预览，检查时间轴/主体/闪烁；对照 t=0/25/50/75/100% 截图。
- Gate 3：上传预览无跳变 + 文件检查通过 + 作品墙可见；未过则回到训练/导出。
- 预期：49 帧 × 40MB ≈1.95GB；可在 4GB 内。

### Stage 4（P2/P3）：8s 训练与 96/48 帧交付

目标：只在 Stage 1–3 稳定后开启。

- 录制：24 台×193 时刻=4632 帧，24fps，8s 实际动作（源动画必须 ≥8s，不能用尾帧填充）。
- 训练：8s 输入；50 帧试训 → 全量；框架按 Stage 2 的 A/B 结果选择。
- 交付：96 帧（fps=11.875）或 48 帧（fps=5.875）；193 帧只做本地全量，不走当前 `/submit`。
- Gate 4：8s 训练/导出/96 帧上传通过；未过不宣称 8s 达标。
- 预期：原始 4,632 帧约 1.7–2.0GB（压缩后）；渲染 25–40 分钟量级；96 PLY≈3.81GB。

### Stage 5：批量与产品化

- 多动作批量录制/训练/导出；每动作独立目录 + `delivery.json`。
- UI 区分“3D 动作包”和“4D 逐帧包”；4D 只展示通过 Gate 的版本。
- 质量/成本台账：每个动作记录帧数、点数、PSNR/SSIM、显存、耗时、版本。

## 6. 多轮验证与求证设计

> “执行前多次验证”不是重复看文档，而是三种独立证据都通过：
> ① 规范/官方实现交叉核对；② 现有代码与实包审计；③ 小样片实测。

### 6.1 三轮求证

| 轮次 | 做什么 | 证据 | 不通过 |
|---|---|---|---|
| V1 依据核对 | 三份规范 + 内部 spec + Open4DGS/4DGaussians/Instant4D README | 本文件第 1 节与源链接；版本/日期 | 修正方案口径 |
| V2 代码/实包审计 | 当前 480/10fps/无24/mask=false；S06 4 片点数不同；训练是静态 3DGS | `rig.ts`、`zip.ts`、实包 metadata、`dev_model_runs` | 不进入 Stage 1 |
| V3 小样片实测 | 2s@24/24 台/1176 帧；50 帧试训；49 帧导出上传 | Stage 1–3 Gate 报告 | 停止，不扩容到 8s |

### 6.2 每阶段硬校验

- 录制：帧数=机位×时刻；每时刻齐全；`times.txt` 单调；mask 存在；实际时长=配置动作时长。
- 训练：canonical N 固定；checkpoint 可复现；PSNR/SSIM；时间一致性抽检。
- 导出：`time_00000.ply` 连续；N 相同；属性/SH 相同；无 NaN/Inf；体积/时长公式。
- 上传：`/submit` 预检通过；草稿预览无跳变；确认上墙。
- 点序：PLY 头不能证明；导出器必须输出 canonical ID 哈希/首末帧点位抽查日志；`delivery.json.fixed_identity=true`。

### 6.3 建议脚本/工具（执行阶段新增）

1. `scripts/check_4d_delivery.py`（本地等价于 `check_supplier_delivery.py`）：
   - 帧数、命名、N、SH、NaN、体积、duration、delivery.json。
2. `scripts/check_4d_capture.py`：
   - 24 台×N 帧齐全、times 步长、mask、分辨率、fps、实际时长。
3. `scripts/export_4d_perframe.py`（框架适配）：
   - 从 checkpoint 导出 `time_*.ply`，固定 canonical，写 `delivery.json` 与哈希。
4. 训练冒烟：
   - 50 帧子序列；记录显存/耗时/PSNR；失败不进入全量。

## 7. 容量、耗时与硬件

| 项 | 2s@24（P0） | 8s@24（P2） |
|---|---:|---:|
| 训练帧（24 台） | 1,176 | 4,632 |
| 原始 PNG 估算 | 0.4–0.6GB | 1.7–2.0GB |
| 渲染耗时（当前 480≈2.5–3min 外推） | 7–12min（需实测） | 25–40min（需实测） |
| 交付 PLY | 49 帧≈1.95GB | 96≈3.81GB / 48≈1.9GB；193≈7.66GB（超 4GB） |
| 训练 GPU | 建议 ≥24GB（4DGaussians/Open4DGS 官方 RTX3090） | 同左或更高；长序列需评测 |
| 本机 | HD530 / 960M 4GB：不适合 4D 训练 | 不适合 |

**结论**：本机只能做录制与导出验证；4D 训练必须用 24GB 级 NVIDIA GPU（本地新卡或云端）。Open4DGS 官方注明 WSL2 未验证，优先 Ubuntu 24.04 + CUDA 12.8 原生环境。

## 8. 风险与决策项

| 风险/决策 | 说明 | 建议 |
|---|---|---|
| 4D 框架 license | Open4DGS-Trigs 为 AGPL-3.0；4DGaussians 需复核 | 商用前法务评审；首批可先 4DGaussians |
| 研究版成熟度 | Open4DGS 初始 research release | 只用于 8s 试点，不进主交付直到稳定 |
| 8s 源动作 | RobotExpressive <3.4s，不能尾帧填充 | 选 BrainStem 长 clip（可截 8s）或新动作 |
| 480 帧改造 | 浏览器内存/ZIP 峰值 | 分卷/流式；P0 只 1176，P2 才 4632 |
| mask 质量 | alpha 与 SAM2 结果差异 | 虚拟先用 alpha；真实再 SAM2/BgMatting |
| 点序不可自动证 | PLY 头不含身份 | canonical ID hash + 首末帧抽查 + 导出器版本 |
| 4GB 上传 | 193 PLY 不可上传 | 2s 49、8s 96/48；193 本地全量 |
| WSL/GPU | 本机无 24GB GPU；WSL2 未验证 | 云端/独立 Ubuntu 训练机 |
| 规范冲突 | 17k vs 30k；8s 193 vs 96 交付 | 以验收质量/上传契约为准，不写死数字 |

## 9. 达标定义（Definition of Done）

一个 4D 动作被认为达标，必须同时满足：

1. **采集**：1 个连续动作，实际时长 2s（P0）或 8s（P2）；24 机位；24fps；1080p；mask；固定位姿。
2. **训练**：同一个 4D/canonical 模型；固定点数/点身份；50 帧试训通过；有 PSNR/SSIM/时间一致性记录。
3. **导出**：从同一 checkpoint 导出时间序列 PLY；N/属性/SH 一致；无 NaN/Inf；命名 `time_*`。
4. **交付**：2s=49 帧（或 1s=25）；8s=96/48（193 仅本地）；总量 ≤4GB；`delivery.json` 完整。
5. **上传预览**：`/submit` 构建成功；t=0/25/50/75/100% 无跳变/主体完整；确认上墙。
6. **不可混淆**：4 个静态 3D 切片只能标为 3D 资产，不得进入 4D 动作目录。

## 10. 开始执行的前置条件

满足以下全部条件后，才进入 Stage 1 改代码：

- [ ] Gate 0 三方确认：首批 2s/49，8s 后置；193 不上传。
- [ ] 选定训练框架/环境（至少一台 24GB GPU，或云端确认）。
- [ ] 选定一个 ≥2s 的连续动作（8s 阶段需 ≥8s 源动作）。
- [ ] 确认 mask 方案（虚拟 alpha 优先）。
- [ ] 确认 4D 框架 license 可用于目标交付。
- [ ] 确认 480→1176 帧的分卷/流式方案与磁盘预算。

## 11. 参考来源（2026-12-03 核对）

- 三份规范附件（本文件同目录来源路径见用户消息）。
- 内部：`src/web-frontend/src/admin/modules/hongyang/orbit-capture/TRAINING-DATA-SPEC.md`
- Open4DGS-Core: https://github.com/ASU-NEM-Labs/open4dgs-core
- Open4DGS-Trigs: https://github.com/ASU-NEM-Labs/open4dgs-trigs
- 4DGaussians: https://github.com/hustvl/4DGaussians
- Instant4D: https://github.com/Zhanpeng1202/Instant4D

> 本方案只定义“如何改、如何验收”，不代表已经开始执行。执行前以 Gate 0 评审结果为准。

## 12. 2026-12-04 数据准备验证

- 输入样片：`tests/out/orbit/4d-BrainStem-animation_0-S02of18-20261204-021929.zip`。
- `scripts/prepare_4d_training.py` 实测产出：24 机位 / 49 时刻 / **1176 帧** / 24fps / **2.0s** / 1920×1080 / mask 1176；`dataset_manifest` schema `web3d-4d-training-dataset/v1`，布局含 `images/cam_XX + masks/cam_XX + sparse/0 + times.txt`。
- 时间轴核对：`frame_timestamps.json` = 49 帧、fps 24、start 2.0s、end 4.0s；`times.txt` 49 个数值（含表头）+ 24 个 pose 文件；`transforms_train.json` 1176 帧，逐帧 `time` 归一化 0..1、`cam_id` 0..23。
- 录制等级已写入 manifest：`training_grade=T0`、`training_grade_ok=false`、`quality_pass_rate_pct=96.6`、warning 为“取景质检合格率未达 T1：97%<99%”。**当前 0 个 T1/T2 片段**；Stage 2 只能做 T0 技术烟测，不能对外称训练级。
- `scripts/bundle_4d_training.py` 实测（带等级字段，取代旧 bundle）：**495MB**（518,598,561 bytes），2385 文件，sha256 `acfdbef0598dc5f609808501c3f7c13cbb624fcd3c480ce6411e3fc1b1871273`。
- Stage 2 环境门禁仍为 false：GTX 960M **4GB**，要求 24GB；本机不跑 canonical 4D 训练。
- 说明：对输入数据集跑 `check_4d_delivery --deep` 会报“没有 time_*.ply”，这是**交付检查器**的预期行为，不代表输入数据缺失；Stage 3 导出后再用同一检查器验收。
- 本地产物（不入库）：`.workbuddy/evidence/4d-prep-grade-20261204/`、`.workbuddy/evidence/4d-bundle-grade-20261204.zip`、`.workbuddy/evidence/4d-capture-inventory-20261204.json`、`.workbuddy/evidence/alpha-014605.json`。
- **全量 26 个 4D ZIP 审计**（`check_4d_capture.py`）：
  - 仅 **1 个**通过完整 alpha 像素检查：`...-021929.zip`（1176 帧，空 mask 0），但录制等级仍为 **T0**（取景 96.6%<99%）。
  - `...-014605.zip` 结构/flag 通过，但 **883/1176 空 mask**（mask 仅 moment 0–12），录制等级 **T0 24.1%**；`...-013148.zip`、`...-020906.zip` 为 24fps/49 时刻但 `alpha=false`。
  - 其余 22 个为 10fps/480 帧（12 个 24 机位、8 个 48 机位）或 12 机位，不满足 P0 输入契约。
- 结论：P0 训练输入契约在 **1 个片段**上已满足并可复现；Stage 2 只能做单片段 50 帧 **T0 技术烟测**；要产出训练级/参数结论，必须补录取景合格率 ≥99% 的 T1 动作（至少 2 个不同动作）并全量 alpha 验证。尚未产生 4D 模型、逐帧 PLY 或时序指标，不能标为“4D 已训练”。

### 12.1 T1=0 的取景根因（2026-12-04）

- 唯一 alpha 干净片段的 40/1176 帧失败，**全部是 edge-cut**，集中在低机位（cam_00–05、09–11）和动作伸展时刻（3–6、14–15、29–30、45–46）。
- 根因：4D 自动取景预检只 `seekMotion(times[0])`（`core/extractor.ts:480`），人形分支在无触边时直接返回不再调整（`core/extractor.ts:156`）；它看不到后半段动作伸展。不是 mask 导出错误，也不是阈值误报。
- alpha 包围盒实测：失败帧主体纵向占满 0.0–0.999；要留 3% 安全边，机位需后退 **6.4%**（半径 2.18m → ≈2.32m）。
- 正确修法：4D 预检跨时刻采样（或取动画包围盒的最坏姿态），在最坏时刻仍满足安全边；修完后必须重录并验证 `quality_report.passRate ≥ 0.99` 才能升 T1。**不得**通过降低 `edgeMax`、裁掉失败帧或改评级阈值来“通过”。
- 证据：`.workbuddy/evidence/alpha-014605.json`、`.workbuddy/evidence/4d-capture-inventory-20261204.json`。
