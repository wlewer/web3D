# 逐帧静态 3DGS → 4D 序列 实施方案 v1.0

> 日期：2026-12-04
> 目标：一个动作 = 同一机位/世界坐标下的 N 个完整静态 3DGS，播放器按时间轴切换，形成 4D 观感。
> 边界：这不是 canonical 4DGS；不要求跨帧同一 canonical 点身份/点序/SH 一致。

## 0. 我们做什么 / 不做什么

- **做**：同一动作、同一虚拟机位/世界坐标下，逐时刻训练完整静态 3DGS；播放器按 24fps 切换模型，形成 4D 观感。
- **不做**：不训练 canonical 4DGS，不要求跨帧同 N/点序/SH，不把 24GB GPU 作为本路线门槛。
- **当前第一阻塞**：序列播放器与序列包契约未实现；不是训练算法，也不是 GPU。
- **当前阶段**：先用现有 4 个时刻做 5 帧小样，验证切帧观感，再扩到 49 帧。

## 1. 与旧 canonical 方案的区别

| 项 | 旧 canonical 4DGS 方案 | 本方案 |
|---|---|---|
| 模型 | 一个 4D 模型，共享固定点集 | 每个时刻一个独立静态 3DGS |
| 训练 | 4DGaussians/Open4DGS（CUDA） | OpenSplat CPU，逐时刻训练 |
| 硬件 | 24GB GPU 门禁 | CPU 即可；不需要 24GB |
| 跨帧一致 | 同 N/点序/SH | 不要求；要求尺度/朝向/格式一致 |
| 交付 | 同一模型导出逐帧 PLY | N 个静态模型按时间索引播放 |

旧方案《4DGS真正达标技术改造方案-v1.0》继续作为 canonical 专项保留，不适用本路线。

## 2. 现有证据与缺口（2026-12-04 代码核对）

- `src/web-frontend/src/components/3d/Spark/SparkViewer.tsx`、`SuperSplatViewer.tsx` 只加载单个模型 URL，没有 `time/frame` 序列参数。
- `backend/app/api/v1/models.py` 的模型资产字段是单个 `model_url/stream_url`，没有帧序列字段。
- 检索未发现 `time_*.ply` 序列加载或 `delivery.json` 上传实现；旧方案里的“模式 B 逐帧 PLY”目前是契约/离线校验脚本（`scripts/check_4d_delivery.py`），不是已接通的线上播放链路。
- 结论：**训练侧 CPU 可做；渲染/上传侧缺少序列播放器与序列包契约，这是本路线当前第一阻塞，不是 GPU。**

## 3. 训练侧要求

1. 同一动作、同一固定机位/世界坐标；每个时刻独立训练静态 3DGS。
2. 每帧模型格式/单位/朝向一致；训练前固定相机与尺度，禁止每帧自动改取景。
3. 每帧单独验收：PSNR/SSIM、覆盖/触边、空 mask、点数；不合格重训该时刻，不整包放过。
4. 参数基线：24v/1000 步/960 为预览；48v/1500 为交付；densify800、mask-hull、留出相机固定。
5. 成本实测：24v/1000 约 16 分钟/时刻；49 时刻约 13 小时；48v/1500 约 20 小时/动作；49 个 PLY 约 2–4GB。

## 4. 播放/交付要求

1. 需要一个按时间轴加载模型的播放器（单场景内切换/预加载，24fps）。
2. 需要一个序列包契约：`time_00000.ply … time_00048.ply` 或等价索引 + `sequence.json`（fps、帧数、时长、相机、版本）。

最小 `sequence.json` 草案：

```json
{
  "schema": "web3d-3dgs-sequence/v1",
  "action": "BrainStem-S03-m00",
  "fps": 24,
  "frames": ["time_00000.ply", "time_00001.ply"],
  "duration_sec": 2.0,
  "camera_rig": "fixed-24",
  "model_version": "v1",
  "coordinate_system": "three.js right-handed Y-up"
}
```

播放器候选：自研 Spark/SuperSplat 序列加载器；PlayCanvas 的 4D page-flip 示例可参考，但需先核许可证与源码，不能当作已接通。
3. 首帧/切帧不能重置相机；所有帧共用同一相机轨迹。
4. 切换策略：直接换模型或交叉淡入；必须实测闪烁/跳变。
5. 上传/发布：模型资产从单 URL 扩展为序列索引；不要求 canonical 点序。

## 5. 验收门禁（建议）

- Gate S1：5 个时刻小样在同一播放器中连续播放，24fps 无明显跳变/闪烁；每帧单独指标达标。
- Gate S2：49 帧整段播放；相邻帧亮度/SSIM 跳变在阈值内；切帧无相机重置；总大小 ≤4GB。
- Gate S3：上传/发布后作品墙可播放，时间轴/相机可交互。
- 任一 Gate 红灯停止扩容，不靠降低阈值通过。

## 6. 下一步

1. 先做 5 时刻小样：使用现有 4 个时刻 + 1 个新时刻，验证切帧观感。
2. 补序列播放器/序列包契约；没有它，训练再多帧也不能形成可交付 4D 序列。
3. 数据侧继续按每帧验收；当前 26 个 4D ZIP 仅 1 个 T0 片段，需补录合格片段。

## 7. 当前数据现实（2026-12-04）

- S06 导出只有 `m00/m03/m06/m09` 四个时刻（源包 1s/10 时刻），约 0.3s 一个关键帧；**不是 2s@24fps 的 49 帧序列**，直接切只能得到约 3.3 帧/秒的幻灯片感。
- 4D ZIP 中只有 1 个片段完整通过 24fps/49 时刻/alpha 检查（且录制等级 T0 96.6%）；要做 49 帧序列，先得补录合格片段或接受关键帧插值。
- 现有模型资产 API/播放器只接收单个 `model_url/stream_url`；没有 `time_*.ply` 序列索引。
- 序列封装器已落地（2026-12-04）：`scripts/package_3dgs_sequence.py` 把逐时刻 PLY 封成 `time_*.ply + sequence.json`（支持 moment→time_sec 关键帧）；单测 2 项通过。
- S06 小样已生成：4 帧、`times_sec=0/0.3/0.6/0.9`、149MB，路径 `.workbuddy/evidence/s06-seq-pilot/seq/`；仍是 4 关键帧，只能做切帧烟测。
- 4 张 poster 的相邻差（PSNR 15.8–17.4、SSIM 0.40–0.59）主要反映 0.3s 间隔的姿态变化，**不能当闪烁指标**；闪烁/跳变必须用连续 24fps 帧或播放器截图序列测量。
- **S06 兼容性实测（2026-12-04）**：4 帧 N=151,296–160,114（可变，帧切换可用）、SH=48 一致；但全点包围盒约 9.4–9.9m，按主体 2.5m 范围 + opacity>0.05 过滤后仅 70.5k–74.2k 点（约 45–47%），说明大量浮点/背景；主体中心 X/Z 跨帧移动约 0.3m（含真实动作）。
- 结论：**当前帧还不是“序列播放就绪”**；播放器会逐帧切出不同的浮点，先要清理背景/浮点、统一尺度和坐标，再做相邻帧验证。不能只因为 PLY 能打开就宣称可播放。
- 已生成清理版候选（2026-12-04）：`seq-clean/` 按 opacity>0.05 过滤，4 帧 69MB、N 70,511–74,238、bbox 0.86–1.88m（原全点约 9.5m 的低不透明度浮点已剔除），manifest 记录 original/kept。该包仍是 4 关键帧；播放器/相邻帧烟测与视觉确认尚未做，不能宣称已验收。
- 固定点数/delivery.json 版（`seq-fixed/`）：4 帧统一 70,000 点、SH 48、delivery.json `points=70000`；`check_4d_delivery --min-frames 4` 仍报 **fixed_identity != true** 与 **duration≠(N-1)/fps**。原因：4 个时刻是稀疏关键帧（0/3/6/9），且现有校验把 canonical 点身份当硬条件；逐帧独立模型无法诚实提供 fixed_identity。
- 结论：现有 4D 交付校验/契约与“逐帧静态 3DGS”路线不完全兼容。要么目标播放器接受 `fixed_identity=false + 显式 times_sec`（本包），要么必须做点身份对齐/canonical（另一条更重路线）。不得把 `fixed_identity` 改成 true 骗过校验。
- 兼容序列的最低检查：PLY 头合法、SH 度一致、同世界坐标/单位、主体占比达标、连续命名/time_sec、逐帧质量；**不要求同 N/点序**（帧切换模式）。
- 因此：
  - 4 个静态 PLY ≠ 可播放 4D 序列；
  - 当前最多做“切帧烟测”，验证切换/相机不重置；
  - 真正的 4D 序列需要 49 帧训练（24v/1000 约 13h，48v/1500 约 20h）或明确的插值/关键帧策略。

## 8. 供应商交付单 v1.0 对齐（2026-12-04）

- 权威执行单：`4DGS供应商交付执行单-v1.0`（用户提供，2026-12-04）。
- 供应商只交：一个动作一个文件夹，`time_00000.ply…` 或 `00000.ply…` 连续；每帧完整静态 3DGS；点数可不同、点序不要求、无 canonical/fixed identity；不写播放器/转码/ONNX/motion；不上传（Mode C 未接）。
- 帧数：4 帧只做切换验证；正式首批 1s@12fps=13 帧、2s@12=25、2s@24=49；100k–160k 点/帧为建议，单帧≤1GB、总量≤4GB。
- 冻结：同动作同机位/世界坐标/尺度、同分辨率/迭代/背景/mask/颜色策略；一动作一版本。
- 本路线校验器：`scripts/check_frame_swap_sequence.py`。对 S06 `seq-fixed` 实测：4 帧、70,000 点/帧、SH48、problems=0；仅警告“4 帧只做切换验证”“70k 低于建议 100k–160k”。
- `check_4d_delivery.py` 是 canonical/web4D 旧交付侧门禁，**不是供应商这条路的验收条件**；不得用它判 3DGS 帧不合格。
- 当前差距：只有 4 帧，需补到 13/25 帧；70k 点低于建议，可放宽 opacity 阈值或增加训练点。

## 9. 13 帧正式样片队列（2026-12-04，已准备未开跑）

- 数据：T0 `4d-BrainStem-animation_0-S02of18-20261204-021929.zip`（24fps/49 时刻/24 机位/alpha）；按 12fps 抽 13 帧（m0,2,…,24）。
- 已导入 13 个包（每帧 24 图），复制到工作区 `models/opensplat/_imports/`；队列：`.workbuddy/evidence/s02-12fps/run_queue.sh`，清单 `.workbuddy/evidence/s02-12fps-queue.json`。
- 配置：24v / 1000 步 / 960 / densify800 / mask-hull；预计 ~16 分钟/帧、**~3.2 小时**总；输出 `models/opensplat/s02_12fps/m000.ply…m024.ply`。
- 交付口径按供应商单：原始帧约 150k 点/帧（建议 100–160k），不做 fixed identity/同点序；opacity 清理版约 70k，仅作诊断，不建议作为正式交付（低于建议）。
- 注意：T0 取景 96.6%<99%，每帧仍要跑 `check_frame_swap_sequence.py` + 原始单帧质检；3.2 小时 CPU 队列需确认后再启动。
- 完整性审计（2026-12-04）：13/13 包均 24 图、无缺图、1920×1080、alpha=true、同一源 ZIP，队列可执行；报告 `.workbuddy/evidence/s02-12fps-readiness.json`。

