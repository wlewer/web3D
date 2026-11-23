# 虚拟人 / 动作库 / 4D 素材闭环 · 技术路线（分析稿）

> 2026-11-23 · 仅方案，不实施；不影响现有录制棚/数字舞台。
> 本文基于用户提供的候选项目与公开检索信息；**许可证与硬件数字未逐项实测，落地前必须复核**。

## 0. 结论（先看这里）

1. **LongCat-Video-Avatar 是音频驱动的 2D 真人感视频模型**（照片+音频→说话视频，MIT 许可），**不输出带骨骼/蒙皮的 3D 资产，也不是多视角 4D 数据**。它能做口播/视频面板/驱动参考，不能直接喂 4DGS。
2. **“虚拟骨骼+肉体+动作库→4D 素材”最快闭环不需要视频重建**：带骨骼的 GLB/VRM 人体 + 动作 clip（BVH/FBX 转 glTF）→ 现有舞台 24 机位 480 帧 T1 管线即可。我们已用 Xbot 验证过 T1。
3. LongCat / 4DAnyone / EmbodMocap 属于 **GPU 云端另一条线**：本机 HD530/GTX 960M 4GB 跑不了；LongCat 1.5 默认需 2×24GB，实测 A800 约 40GB、生成 1 秒成片约 44 秒计算。本仓库只做任务队列与接口，不内置权重。

## 1. 三类候选，别混在一起

| 类别 | 代表 | 本质 | 对咱们的用法 |
|:--|:--|:--|:--|
| 骨骼/肉体 | SOMA-X、Anny、VitruvianGodot、VRM/glTF 人体 | 可驱动 3D 人体（骨骼+蒙皮） | 直接做舞台演员；需统一到 glTF/VRM humanoid 并做尺度/朝向校正 |
| 动作库 | CMU-FBX、BONES-SEED、StayStill、digital-human-expression-gesture-db、action3D、RGB MoCap | 骨骼动画/视频转动画 | 转 glTF 后挂到演员；当前渲染器只播第一段 clip，需补每演员 clip/时间偏移 |
| 视频/4D 重建 | LongCat-Video-Avatar、4DAnyone、EmbodMocap | 2D 视频生成 / 视频→4D | 2D 口播面板；或 GPU 云端重建后再进舞台，不能当骨骼资产 |

### 1.1 LongCat（已核实的关键事实）

- 输入：照片（可选）+ 音频（+文本）；输出：**2D RGB 视频**（口型同步、长视频续写）。
- 许可：报道为 MIT；权重在 Hugging Face，仓库为统一代码库。落地前以官方 LICENSE 原文为准。
- 硬件：1.5 默认双卡上下文并行（约 2×24GB），INT8+480P 可降门槛但很慢；实测评测 A800 约 40.5GB 峰值、82 秒成片约 1 小时。
- 结论：**适合做“会说话的数字人视频/视频屏内容”，不适合直接作为 4DGS 多视角演员**。

### 1.2 4DAnyone / EmbodMocap

- 从单段手机视频恢复人体动作并合成多视角/4D；4DAnyone 官方完整版 6 机位推理峰值约 43GB。
- 用途：真实人物（非虚拟资产）快速得到类 4D 数据；属 P3/云端 GPU 线，需单独验收重建质量与许可证。

## 2. 推荐闭环（按投入从小到大）

### 闭环 A：骨骼人体 + 动作库 → 4D T1（优先，无 GPU）

```
humanoid.glb/VRM (骨骼+蒙皮)
  → 动作库 clip (BVH/FBX → glTF，Blender headless)
  → 动作重定向到 humanoid
  → 舞台演员（现有 StageCaptureAdapter/StageMultiViewport）
  → 24 机位 × 20 时刻 × 1080p → QC → ZIP → T1
```

- 已验证基础：Xbot 3 演员 480 帧 T1；缺的是“动作库接入 + 每演员 clip 选择”。
- 需要补：
  1. 演员规范：统一 humanoid 骨骼命名/尺度/朝向；VRM humanoid 或 glTF 骨骼；
  2. 转换：BVH/FBX → glTF（Blender headless 脚本），保留 clip 名/时长；
  3. 渲染：每演员可指定 clip、起始秒、速度；当前只播第一段 clip；
  4. 验收：1–3 演员各 2–3 个动作 → T1 包 + 不同动作帧差异。

### 闭环 B：音频驱动 2D 数字人（LongCat，云端 GPU）

```
音频(+照片) → LongCat-Avatar 云端 Worker → 10s~数分钟 2D 视频
  → 视频屏/数字人面板（非 4DGS）或作为后续重建的驱动视频
```

- 队列：复用 `stage_jobs`，新增 kind `avatar_video`；状态机不变。
- 本机不部署；需外部 GPU（≥24GB，建议 48GB 级）与任务成本看板。
- 验收：10 秒音频 → 可播视频；失败码可读；成本可见。

### 闭环 C：真实人物视频 → 4D（4DAnyone/EmbodMocap/GaussianAvatar）

```
手机视频 → 动作恢复/多视角合成 → 4D 重建 → 舞台/4DGS 训练包
```

- 43GB 级显存；属 P3 真棚/云端能力，先做 2–5s 短片。
- 验收：多视角一致性、身份稳定、T1/T2；许可证逐项复核。

## 3. 许可证与合规风险（落地前逐项复核原文）

| 资产/库 | 声称许可 | 风险 |
|:--|:--|:--|
| LongCat-Video / Avatar | MIT（报道） | 需核对 LICENSE 与权重条款；商用前复核 |
| SMPL / SMPL-X | 非商用（需商业授权） | **不能默认商用**；AMASS 同理 |
| CMU-FBX | 免费公开 | 逐条核对原始条款与署名要求 |
| Mixamo | Adobe 条款 | 账号/再分发限制，不能当“完全自由” |
| BONES-SEED / StayStill / expression-gesture-db | 待核 | 用户提供名称，官方许可证未核实 |
| Anny / SOMA-X / VitruvianGodot | Anny/SOMA 待核；VitruvianGodot 声称 CC0 | 以仓库 LICENSE 原文为准 |
| 4DAnyone / EmbodMocap | 待核 | 商用与权重条款需单独评审 |

**原则：没有明确商用许可的资产，只能做研究验证，不能进训练素材交付链。**

## 4. 工程接口（与现有系统对齐）

- 演员：继续用 `SceneInstance` + `stageActor`；新增 source `rigged_avatar`（或复用 `url_import`），不改表。
- 动作：存 glTF 内嵌 clip；演员参数建议 `stageActor.motion: {kind:'clip', clip, startSec, speed}`（现有结构已支持 kind/clip，需补 startSec/speed）。
- 队列：`stage_jobs.kind` 预留 `avatar_video`、`avatar_4d`；先不扩枚举，评审后加。
- 存储：视频/权重/4D 包走对象存储或受控目录，禁止提交大文件到 Git。
- 研究仓库：只浅克隆代码，不拉权重；清单见 [REPOS.md](./REPOS.md)。

## 5. 阶段与验收（V 系列，不占用 G0–G4 现有门禁）

| 阶段 | 内容 | 验收 |
|:--|:--|:--|
| V0 | 方案与候选清单（本文） | 文档入册；许可证风险明列 |
| V1 | 动作库 v1 + 每演员 clip/时间偏移 + BVH/FBX→glTF | 1–3 演员各 2–3 动作 → 480 帧/1080p/T1；动作帧差异可证 |
| V2 | LongCat 云 Worker（2D） | 10s 音频→可播视频；成本/失败码可见；不冒充 4D |
| V3 | 视频→4D 重建接入 | 2–5s 短片；多视角一致；T1/T2；GPU 成本记录 |
| V4 | 动作库扩展/文本检索动作 | 文本→动作→T1 包；许可证结论入档 |

## 6. 明确不做

- 不把 LongCat 权重/大模型放进本仓库；本机不自称可跑 14B 视频模型。
- 不把 2D 说话视频当 4DGS 训练素材（除非走重建并验收）。
- 不默认使用 SMPL/AMASS 等非商用资产交付客户。
