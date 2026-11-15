# 3DGS 输入数据契约技术方案 v2.0（打通 v1.2 抠图底座 → 训练器可消费数据集）

> 生成日期：2026-08-08 | 状态：设计阶段（契约前置，C++ 侧未编码）
> 上游唯一可信源：`SAM2抠图能力增强技术方案-v1.2.md`（抠图能力，产出 matted_url/angle_deg/mask_input_b64）
> 下游目标态愿景：`OK-顶级高清 3DGS 模型生成技术方案`（含深度/超分/闭环，本方案只做其阶段 1-2 落地契约层）
> 铁律：本方案**只打通"输入信息"**，不含深度估计、超分、闭环精修（留 v2.1+）。先把第一道门做扎实。

---

## 〇、定位与边界（先说清楚不做什么）

### 0.1 为什么独立成 v2.0 而非续写 v1.2
- **作用域不同，不构成版本迭代**：v1.2 终点是「交付 matted_url(≥8张) → 导入高斯按钮满足」（1.3 链路图 / 验收第 9 条），只负责「产出透明 PNG 并让按钮可点」，**不负责训练器真正吃到 mask**。
- v1.2 的「覆盖不新建」约定（v1.2 第 4 行）针对 **SAM2 抠图主题内部**迭代；跨主题硬塞会破坏其单一主题性，违背 v1.2 自身的模块化理念（3.5 节）。
- 二者是**上下游串联**：v1.2 的 L1~L4 终点（matted_url 就绪）正好是本方案 G0 起点。因果链 `抽帧→传播→候选→负样本→精修` 之后接 `打包→位姿→掩蔽训练→闭环`，顺序不冲突、不重叠。
- **结论：相互配合、符合阶段执行逻辑，不重新推倒。**

### 0.2 与「OK-顶级高清 3DGS」方案的关系
该文档是**目标态愿景**（5 阶段含深度/超分/闭环精修）。本方案明确定位为其**阶段 1-2 的落地契约层**：
- 阶段 1（输入打通）= 本方案 G1~G4
- 阶段 2（掩蔽训练）= 本方案 G3 的 C++ fork 改造
- 深度/超分/闭环 = 后续 v2.1+，不在本方案范围

### 0.3 决定性事实（来自代码核查，制定本方案的前提）
| 层 | 检查项 | 现状 | 影响 |
|---|---|---|---|
| `vendors/openSplat/train_pipeline.py` argparse | `--mask_dir` / `--poses` | **无**，仅 `--images_dir` | P0① 必须新增参数 |
| `vendors/openSplat/input_data.cpp` | `mask\|alpha\|RGBA\|CV_8UC4` | **0 命中** | C++ 加载器不读 alpha，须加读通道逻辑 |
| `vendors/openSplat/opensplat.cpp:152` | `model.mainLoss(rgb, gt, ssimWeight)` | **三参签名无 mask 位** | 掩蔽损失需改 `model.hpp/cpp` 并重编译 |
> **结论**：G3 的 P0①（掩蔽损失）不是 Python 层能绕过的，是 **C++ fork 级改造**（或改走 RGBA 预乘/绿幕规避，见 G3.4 折中路径）。本方案把它列为独立高成本任务，不低估工期。

---

## 一、链路全景（v1.2 出口 → 2.0 入口 → 训练器）

```
[v1.2 出口]  matted_url(RGBA PNG) + angle_deg + mask_input_b64(256×256)
      │
      ↓ G1 数据集打包
[标准目录]  images/{name}.png (RGBA)  +  masks/{name}.png (二值,由 mask_input 升采样)  +  manifest.json
      │
      ↓ G2 相机位姿
[COLMAP 先验]  cameras.txt / images.txt  (绕 Y 轴解析解,消费 angle_deg)
      │
      ↓ G3 训练器掩蔽  (train_pipeline --mask_dir --poses)
[OpenSplat C++ fork]  input_data.cpp 读 alpha  +  model.mainLoss 加 mask 参  →  掩蔽 L1/SSIM 损失
      │
      ↓ G4 可行性闸门 (导出前自检)
[合格数据集]  视角数≥20  +  matted 覆盖率达标  +  track_ok 占比达标
      │
      ↓
[3DGS 点云/模型]  ← 第一道门打通
```

---

## 二、G1 数据集打包（v1.2 产物 → 训练器标准输入）

### 2.1 输入（来自 v1.2 验收后真实存在的字段）
- `matted_url`：RGBA PNG，主体透明背景（v1.2 验收第 9 条 ≥8 张）
- `angle_deg`：每帧 0°→360° 均匀分布（v1.2 1.1 节，frame 记录已有）
- `mask_input_b64`：256×256 单通道灰度 PNG base64（v1.2 2.2 节，可升采样为全分辨率 mask）

### 2.2 输出目录约定（训练器契约）
```
{dataset_root}/
├── images/          # RGBA PNG，文件名与 v1.2 frame.name 同名（如 000_020deg.png）
├── masks/           # 二值 PNG（0/255），与 images/ 同名对应
├── manifest.json    # 元数据：每帧 {name, angle_deg, matted_url, track_ok, mask_coverage}
└── colmap/          # G2 产出（见第三节），放 cameras.txt / images.txt
```

### 2.3 mask 生成策略
- **首选**：由 `mask_input_b64`(256×256) 双线性升采样到原图分辨率 → 二值化(阈值 0.5) → `masks/{name}.png`
- **兜底**：若 `mask_input_b64` 缺失，用 `matted_url` 的 alpha 通道 > 0 直接作 mask
- **理由**：mask_input 是 SAM2 的低分辨率 prompt，升采样足够训练用；避免回跑 v1.2 重新导出全分辨率 mask

### 2.4 manifest.json schema
```json
{
  "source": "v1.2-sam2-matting",
  "frames": [
    {
      "name": "000_020deg",
      "angle_deg": 20,
      "image": "images/000_020deg.png",
      "mask": "masks/000_020deg.png",
      "matted_url": "http://.../000_020deg.png",
      "track_ok": true,
      "mask_coverage": 0.42
    }
  ],
  "stats": { "total": 18, "track_ok_count": 17, "avg_coverage": 0.38 }
}
```

### 2.5 实现落点
- 前端：在 `MattingOpsBar`「导入高斯生成」旁新增「导出训练数据集」按钮，调用新增后端端点 `/dataset/export`
- 后端：新增 `dataset.py`，`/dataset/export` 接收 `task_id` → 拉取 v1.2 `_tasks[task_id].frames` → 下载 matted_url → 生成 images/masks/manifest → 返回 `{dataset_root, manifest}`
- **不落库**：与 v1.2 一致，走 localStorage / 临时目录桥接，避免 schema 迁移

---

## 三、G2 相机位姿（消费 angle_deg → COLMAP 先验，解决纯旋转退化）

### 3.1 问题背景
角度模式抽帧（v1.2 `mode=angle`）是「同一主体、不同朝向」的理想重建输入，但**纯旋转视频 COLMAP SfM 会退化**（无平移 → 无法三角化）。必须用 `angle_deg` 构造解析相机先验。

### 3.2 解析解（绕 Y 轴均匀分布）
- 设主体中心在原点，相机距离 `R`（可由 v1.2 抽帧参数或默认 1.0）
- 第 i 帧相机位置：`pos_i = (R·sin(θ_i), 0, R·cos(θ_i))`，`θ_i = angle_deg_i · π/180`
- 相机朝向：始终 look_at 原点 `(0,0,0)`，up 向量 `(0,1,0)`
- 内参：从抽帧分辨率推导 `fx=fy=max(W,H)·fov_factor`（fov_factor 默认 1.2，可配置）

### 3.3 COLMAP 文件格式
`colmap/cameras.txt`：
```
1 PINHOLE {W} {H} {fx} {fy} {cx} {cy}
```
`colmap/images.txt`：
```
1 {qw} {qx} {qy} {qz} {tx} {ty} {tz} 1 {name}.png
...
```
（四元数由 look_at 方向推导，T 为 `-R_matrix · pos`）

### 3.4 与 OpenSplat 对接
- `train_pipeline.py` 新增 `--poses colmap/` 参数 → 加载 `images.txt` 作相机初始化先验
- 若用户未提供 angle_deg（time 模式），则 `--poses` 留空，OpenSplat 走默认 COLMAP 自动 SfM（仍可跑，仅纯旋转视频效果差）
- **收益**：angle_deg 是 v1.2 **已产出但被下游丢弃**的资产，捡回来成本最低、收益最高（直接解决 Sf�M 退化）

### 3.5 实现落点
- 后端 `dataset.py` `/dataset/export` 在 G1 打包后顺带生成 `colmap/` 先验（消费 `angle_deg`）
- 新增 `pose_utils.py`：`angle_deg_list → cameras.txt/images.txt` 解析函数（纯几何，无深度学习依赖）

---

## 四、G3 训练器掩蔽（train_pipeline 改造 + C++ fork）

### 4.1 参数扩展（Python 层，低成本）
`train_pipeline.py` argparse 新增：
```
--mask_dir      PATH    二值 mask PNG 目录（与 images/ 同名）
--poses         PATH    COLMAP images.txt/cameras.txt 先验（G2 产出）
--mask_weight   FLOAT  掩蔽损失权重 λ，默认 1.0
```
- 加载逻辑：若 `--mask_dir` 提供，则每帧 load mask 并下传 C++；若 `--poses` 提供，则覆盖默认相机初始化

### 4.2 C++ 加载器改造（input_data.cpp，中成本，需重编译）
- 当前 `input_data.cpp` 搜 `mask|alpha|RGBA|CV_8UC4` **0 命中** → 不读 alpha
- 改造点：
  1. 图像加载允许 4 通道（CV_8UC4），分离 RGB 与 alpha
  2. 若 `--mask_dir` 提供，优先用 mask 文件；否则用 alpha>0 推导 mask
  3. mask 作为额外 tensor 传入 `mainLoss`

### 4.3 损失函数改造（model.hpp / opensplat.cpp，高成本，需重编译）
当前签名（opensplat.cpp:152）：
```cpp
model.mainLoss(rgb, gt, ssimWeight);   // 三参，无 mask
```
修正为（**修正"OK-顶级高清 3DGS"原写法的分母 bug**）：
```cpp
// mask: 与 gt 同分辨率单通道 [0,1]
auto maskedL1 = ((l1 * mask).sum() + 1e-6) / (mask.sum() + 1e-6);
auto maskedSSIM = ((ssim * mask).sum() + 1e-6) / (mask.sum() + 1e-6);
model.mainLoss(rgb, gt, mask, ssimWeight, maskWeight);
//   = maskedL1 + maskWeight * maskedSSIM
```
> ⚠️ **原方案分母 bug**：直接 `(l1*mask).mean()` 会因 mask 区域外像素为 0 而低估损失；必须用 `sum()/mask.sum()` 归一化到有效像素区域。

### 4.4 折中路径（不重编译 C++，低成本替代）
若暂不想动 C++ fork，可用 **RGBA 预乘黑底 + 背景纯色化**：
- Python 层：matted_url 的 RGB 预乘 alpha 后贴纯黑底 → `images/{name}.png` 变 RGB 黑底图
- 代价：边缘有轻微色渗（黑色渗入半透明边缘），重建边缘略糊
- 适用：快速验证 G1/G2 链路，不用于生产
- **建议**：G1/G2 先用折中路径端到端跑通验证；G3 的 C++ fork 作为独立高成本任务排期

### 4.5 实现落点
- Python：`train_pipeline.py` 加 `--mask_dir/--poses/--mask_weight`（4.1）
- C++：`input_data.cpp` + `model.hpp/cpp` + `opensplat.cpp`（4.2/4.3），需 `cmake` 重编译 OpenSplat
- 折中：`dataset.py` 导出时加 `bg_color` 参数（black/white/green），默认 black

---

## 五、G4 可行性闸门（导出前自检，补 v1.2 门槛错位）

### 5.1 问题：v1.2 门槛(≥3) 与重建需求(20-40) 错位
v1.2 验收第 9 条要求「≥8 张 matted_url → 按钮满足」，但 3DGS 重建通常需要 **20-40 视角**才能稳定。若只产 8 张就进训练，重建质量差。

### 5.2 闸门规则（导出数据集前强制自检）
| 检查项 | 阈值 | 不达标处理 |
|---|---|---|
| 视角数 `360/angle_step` | **≥20**（建议 18~36） | 警告：视角不足，重建可能空洞；允许强制继续 |
| matted 覆盖率 `avg_coverage` | **≥0.05**（主体占比不能太小） | 错误：疑似未抠出主体，禁止导出 |
| track_ok 占比 | **≥0.8** | 警告：部分帧跟踪失败，建议先 v1.2 精修 |
| mask 分辨率匹配 | images 与 masks 同名且尺寸一致 | 错误：mask 缺失/错位 |

### 5.3 实现落点
- 后端 `/dataset/export` 返回 `{ok: bool, warnings: [], errors: []}`
- 前端「导出训练数据集」按钮：errors 非空则禁用导出并红字提示；warnings 弹确认框

---

## 六、与 v1.2 的字段续接契约（钉死，避免后续遗忘）

| v1.2 字段 | 类型 | 2.0 消费方 | 续接方式 |
|---|---|---|---|
| `matted_url` | str(RGBA PNG URL) | G1 images/ | 下载 → 存 images/{name}.png |
| `angle_deg` | float | G2 colmap/images.txt | 绕 Y 轴解析解 → 相机先验 |
| `mask_input_b64` | str(base64 256×256) | G1 masks/ | 升采样 → 二值 masks/{name}.png |
| `track_ok` | bool | G4 闸门 | 统计 track_ok 占比 |
| `name` | str | G1/G2 全链路 | 文件名锚点（images/masks/colmap 同名） |

> **铁律**：上述字段为 v1.2↔2.0 正式接口契约。v1.2 任何改动不得删除/重命名这些字段；若需扩展，新增字段而非破坏现有契约。

---

## 七、实施顺序（严格，不跳步）

1. **G1 + G4（先做，纯 Python，零 C++ 风险）**
   - 后端 `dataset.py` + `/dataset/export` + 闸门自检
   - 前端「导出训练数据集」按钮
   - 验收：v1.2 真实 matted_url → 导出 images/masks/manifest + colmap 先验，闸门拦截不合格集
2. **G2（纯几何，零深度学习）**
   - `pose_utils.py` angle_deg → COLMAP 解析
   - 验收：纯旋转视频也能产出合法 cameras.txt/images.txt
3. **G3 折中路径（快速验证端到端）**
   - `dataset.py` 加 `bg_color` 参数，导出黑底 RGB
   - 验收：OpenSplat 原版（不改 C++）能吃黑底图跑出点云
4. **G3 C++ fork（高成本，独立排期）**
   - `train_pipeline.py` 加 `--mask_dir/--poses` → `input_data.cpp` 读 alpha → `model.mainLoss` 加 mask
   - 验收：掩蔽损失生效，背景区域不贡献梯度，重建主体干净
5. **回流 v1.2**：在 v1.2 末尾加「§十、2.0 续接契约」节，声明上述字段为正式下游接口（见本方案第六节）

---

## 八、风险与对策

| 风险 | 对策 |
|------|------|
| C++ 重编译环境缺失 | G3 折中路径先验证；C++ fork 前确认本地有 CMake + CUDA 工具链 |
| mask_input 升采样模糊 | 兜底用 alpha 通道；升采样用双线性 + 轻微形态学膨胀补边 |
| angle_deg 精度不足（抽帧步长粗） | G4 闸门警告视角数；建议 angle_step≤18°（≥20 视角） |
| COLMAP 先验与 OpenSplat 坐标系不一致 | pose_utils 单测：已知 angle → 校验 look_at 四元数正确性 |
| 纯旋转视频仍退化（angle_deg 丢帧） | track_ok=false 帧不进 colmap，G4 闸门拦截低占比 |
| v1.2 字段变更破坏契约 | 第六节铁律锁定；v1.2 改动须同步评审本方案 |

---

## 九、验收标准

### G1/G4
1. `/dataset/export` 返回合法 `images/` + `masks/` + `manifest.json` + `colmap/`
2. mask 由 mask_input_b64 升采样或 alpha 兜底，二值正确
3. G4 闸门：视角<20 警告、coverage<0.05 错误、track_ok<0.8 警告、mask 错位错误

### G2
4. `pose_utils` 单测：angle_deg 序列 → cameras.txt/images.txt 合法且 look_at 正确
5. 纯旋转视频（无平移）也能产出可用先验

### G3 折中
6. 黑底 RGB 导出 → OpenSplat 原版跑通出点云

### G3 C++ fork
7. `--mask_dir` 生效：input_data 读 alpha/mask，mainLoss 掩蔽，背景不贡献梯度
8. 重建主体边缘干净，无背景色渗（对比折中路径）

### 整体
9. 端到端：v1.2 抽帧→传播→精修→导出→OpenSplat 掩蔽训练→点云，第一道门打通
10. 全程无需回改 v1.2 字段契约（第六节铁律守住）

---

## 十、反向参数契约（2.0 → 1.2 强制约束清单 · 防偏离核心）

> **核心目的**：本章是防止 v1.2 在后续迭代中偏离 2.0 接入要求的关键。
> v1.2 是"上游唯一可信源"，但它的迭代容易只从"抠图体验"出发，忽略下游 3DGS 训练器的硬性参数需求。
> 本章把 2.0 需要的**每个参数、坐标系、精度、命名、阈值**以"强制约束"形式反向钉死，并逐条标注"若 1.2 改动 X，会破坏 2.0 的 Y"。
> **铁律**：v1.2 任何改动若触及下表"1.2 侧约束"列，必须同步评审本方案并升级版本号。

### 10.1 参数契约总表（1.2 产出 ↔ 2.0 消费 ↔ 偏离后果）

| # | 参数 | 1.2 侧约束（强制） | 2.0 消费方 | 若 1.2 偏离的后果 |
|---|------|-------------------|-----------|-----------------|
| P1 | `angle_deg` | 必须保留且**不为 null**（angle 模式）；精度 ≥0.1°；均匀分布（步长由抽帧参数决定） | G2 相机先验、G4 视角数 | 改为 null/丢弃 → G2 退化回自动 SfM，纯旋转视频重建失败 |
| P2 | `matted_url` | 必须是 **RGBA PNG**（alpha=主体不透明）；编码无损；URL 长期可访问（导出时仍在线） | G1 images/、G4 coverage | 改为 RGB 黑底 JPEG → G1 无法分离 alpha，mask 兜底失效 |
| P3 | `mask_input_b64` | 必须是 **256×256 单通道灰度 PNG base64**；值与最终 mask 语义一致（白=主体） | G1 masks/ 升采样 | 改分辨率/通道 → G1 升采样尺寸不匹配，mask 错位 |
| P4 | `track_ok` | 必须随 propagate 返回；false 帧须显式标记 | G4 闸门、G2 丢帧 | 不返回/恒 true → G4 闸门失效，坏帧进训练 |
| P5 | `name` | 必须**全局唯一**且含角度信息；格式约定 `_{seq:03d}_{angle:03d}deg`（如 `000_020deg`，seq 在前 angle 在后）✅ **D1 已修正（2026-08-08，`media.py:226`）** | G1/G2 全链路文件名锚点 | 重名/无角度后缀 → 文件覆盖、colmap 无法对应 |
| P6 | `frame` 序列顺序 | 必须按 `angle_deg` 升序排列（0°→360°） | G2 相机环绕方向、G4 视角均匀性 | 乱序 → 相机环绕方向错乱，重建扭曲 |
| P7 | 抽帧步长 `angle_step` | 必须可配置且**回传前端**（用于 G4 算视角数 `360/angle_step`） | G4 视角数计算 | 不回传 → G4 无法算视角数，闸门失效 |
| P8 | `coverage` 预计算 | 建议 v1.2 直接算 `mask_coverage` 存入 frame（避免 2.0 重复读图） | G4 coverage 闸门 | 不预存 → 2.0 需重新解码 PNG 算覆盖，性能损耗 |

### 10.2 1.2 抽帧参数对 2.0 的隐性约束（常被忽略）

| 1.2 抽帧参数 | 2.0 依赖点 | 约束说明 |
|---|---|---|
| `angle_step`（角度步长） | G4 视角数 = 360/angle_step | **必须 ≤18°**（保证 ≥20 视角）；v1.2 UI 默认值应设为 15°~18°，而非当前可能的粗步长 |
| `mode=angle` vs `mode=time` | G2 是否产相机先验 | angle 模式才产 `angle_deg` 序列；time 模式 G2 退化为自动 SfM。v1.2 应在 UI 明示"角度模式 = 3D 重建推荐" |
| 分辨率 `W×H` | G2 内参 fx/fy、G3 mask 分辨率 | 必须回传 manifest，G2 用其推导 `fx=fy=max(W,H)·fov_factor` |
| 帧数下限 | G4 闸门 | v1.2 当前验收 ≥8 张过松；建议 angle 模式 UI 提示"重建推荐 ≥20 张" |

### 10.3 接口契约版本化（防静默破坏）

- v1.2 与 2.0 之间设**契约版本号** `contract_version`（当前 `1.0`）
- `/dataset/export` 请求须带 `contract_version`；若 1.2 改了 P1~P8 任一字段，必须 bump 版本并通知 2.0 侧
- 2.0 侧校验 `contract_version` 匹配，不匹配则拒绝导出并提示"v1.2 契约已变更，需升级 2.0"
- **目的**：让"1.2 偷偷改字段"从"静默破坏 2.0"变成"显式版本冲突"，可被 CI/人工评审捕获

---

## 十一、坐标系与单位铁律（统一 1.2 与 2.0 语言）

> 角度、位置、图像坐标若各说各话，是 1.2↔2.0 最隐蔽的偏离源。本章钉死。

### 11.1 角度坐标系
| 量 | 约定 | 说明 |
|---|---|---|
| `angle_deg` 定义 | 绕 **Y 轴**顺时针（从顶部俯视），0°=正面，90°=右侧面，180°=背面，270°=左侧面 | 与 2.0 G2 绕 Y 轴解析解一致 |
| 单位 | 度（°），浮点，范围 [0, 360) | 禁止用弧度（2.0 内部转换 `θ=angle_deg·π/180`） |
| 升序 | 0°→360° 单调递增 | 见 10.1 P6 |

### 11.2 相机坐标系（OpenSplat/COLMAP 约定）
- 坐标系：**右手系，Z 轴向前（相机看向 -Z）**，与 COLMAP 默认一致
- 相机位置 `pos_i = (R·sinθ, 0, R·cosθ)`（绕 Y 轴，θ 从正面起算）→ 看向原点
- up 向量 `(0,1,0)`
- ⚠️ **若 1.2 未来改用"绕 X 轴俯仰"或"任意轴"，必须同步改 G2 解析解并 bump contract_version**

### 11.3 图像坐标系
- 原点：左上角 (0,0)，x 向右，y 向下（OpenCV/PIL 惯例）
- `mask_input_b64` 256×256 与原始图同 orientation，无翻转
- ⚠️ 若 1.2 前端显示时做了镜像（自拍模式），必须保证 `matted_url` 与 `mask_input` 同镜像，否则 G1 mask 与 image 左右颠倒

### 11.4 尺度与单位
- 相机距离 `R`：无量纲（归一化到主体包围盒直径=1.0），2.0 内部用，不依赖真实物理尺寸
- mask coverage：比例值 [0,1]，无单位

---

## 十二、字段精度与格式约束（细节钉死）

| 字段 | 精度/格式约束 | 理由 |
|---|---|---|
| `angle_deg` | float，保留 1 位小数；文件名用整数度（如 `020deg`） | 防止浮点噪声导致文件名不一致 |
| `mask_input_b64` | 严格 256×256、单通道、PNG、base64 无换行 | SAM2 `predict` 的 `mask_input` 要求低分辨率 prompt，尺寸错则推理失败 |
| `matted_url` | HTTPS/HTTP 可访问，PNG 无损，alpha 8bit | 有损压缩（JPEG）破坏 alpha |
| `name` | `^\d{3}_\d{3}deg$` 正则（如 `000_020deg`）；角度部分必须与 `angle_deg` 四舍五入一致 | G2 解析文件名提取角度的兜底（双保险，不依赖 frame 字段） |
| `track_ok` | bool，propagate 必返；不允许 undefined | G4 统计分母 |
| `mask_coverage` | float [0,1]，2 位小数 | G4 阈值比对 |

### 12.1 文件命名双锚点机制（防 name 与 angle_deg 不一致）
- G2 优先用 frame.angle_deg 构造相机先验
- **兜底**：若 frame.angle_deg 缺失，从 `name` 正则提取 `_(\d{3})deg` 还原角度
- 若两者冲突（name 说 020deg 但 angle_deg=25）→ G4 闸门报"角度锚点冲突"错误，阻止导出
- **目的**：即使 1.2 某帧 angle_deg 写错，2.0 也能在导出时捕获而非训练时崩

---

## 十三、1.2 偏离预警机制（把"防偏离"工程化）

### 13.1 代码评审检查点（PR 模板必填）
任何修改以下 v1.2 文件的 PR，必须在描述中勾选：
- [ ] 是否改动 `frame` 字段结构（P1~P8）？若是 → 已同步评审 `3DGS输入数据契约技术方案-v2.0.md` 第十节并 bump `contract_version`
- [ ] 是否改动 `matted_url` 生成逻辑（RGBA/编码）？若是 → 已确认 G1 仍可分离 alpha
- [ ] 是否改动抽帧 `angle_step` 默认值？若是 → 已确认 G4 视角数 ≥20 仍满足
- [ ] 是否改动 `name` 命名规则？若是 → 已确认 12.1 正则仍匹配

### 13.2 自动化自检（dataset.py 内置于 /dataset/export）
`/dataset/export` 在打包前强制跑"契约一致性校验"，返回 `contract_check` 字段：
```json
{
  "contract_version": "1.0",
  "contract_check": {
    "angle_deg_non_null": true,
    "matted_rgba": true,
    "mask_input_256": true,
    "name_angle_consistent": true,
    "frames_sorted": true,
    "coverage_present": true
  },
  "errors": [],
  "warnings": []
}
```
任一 `contract_check` 项为 false → 加入 `errors`，前端红字阻断导出。
**效果**：即使 1.2 偏离，2.0 在导出第一步就报错，不会让坏数据进训练器。

### 13.3 静态断言（pose_utils 单测）
`pose_utils.py` 单测内置"角度→四元数→look_at 反向校验"：
- 输入 `angle_deg=0` → 相机在 (0,0,R) 看向原点 → 四元数 q≈(0,0,0,1)
- 输入 `angle_deg=90` → 相机在 (R,0,0) → 看向 -X 方向
- 若 1.2 改了角度定义（如改绕 X 轴），单测失败，CI 红

---

## 十四、深度逻辑链路复盘（1.2→2.0 因果不漏项）

> 本节用"如果…那么…"复盘整条链路，确认 1.2 每个决策点都有 2.0 对应约束，无悬空。

| 1.2 决策点 | 2.0 依赖 | 已约束章节 |
|---|---|---|
| 抽帧选 angle 还是 time | G2 是否产先验 | 10.2 / 11.1 |
| 抽帧步长设多少 | G4 视角数 | 10.2 P7 / 5.2 |
| 传播首帧用 box 还是 polygon | mask 质量 → G1 mask 升采样精度 | 10.1 P3 |
| 精修轮次 1~3 | mask 边缘质量 → G3 重建边缘 | 10.1 P3（间接） |
| 导出 matted_url 格式 | G1 alpha 分离 | 10.1 P2 / 12 |
| 是否保留 angle_deg 字段 | G2 相机先验 | 10.1 P1 / 11.2 |
| frame 排序方式 | G2 环绕方向 | 10.1 P6 |
| name 命名规则 | G1/G2 文件锚点 | 10.1 P5 / 12.1 |
| 导入高斯按钮阈值 ≥8 | G4 闸门 ≥20 提示 | 5.2 / 10.2 |
| 是否预存 coverage | G4 性能 | 10.1 P8 |

> **结论**：上表 10 个决策点全部有 2.0 约束覆盖，无悬空。1.2 后续迭代若动以上任一点，必触发 13.1~13.3 预警。

---

## 十五、待用户拍板 / 后续
- [ ] 是否按 G1→G2→G3折中→G3 C++→回流 v1.2 顺序启动（建议先 G1+G4）
- [ ] G3 C++ fork 是否本地有 CMake+CUDA 工具链（决定排期）
- [ ] v1.2 是否同步补「§十、2.0 续接契约」节（本方案第六节已定义内容）
- [ ] 深度/超分/闭环是否排 v2.1+（本方案 0.2 节已划界）
- [ ] 是否将第十~十四节的反向契约机制落地为 PR 模板 + dataset.py 内置 contract_check（防偏离工程化）

---

## 十六、算力调度补充卷（CPU 本地 ↔ GPU 云端双路线）

> 本方案（v2.0）只定义**数据契约**，不涉"谁在哪个设备跑"。算力调度独立成篇，避免污染 G1~G4 字段钉死：
> **`3DGS训练算力双路线方案-CPU本地与GPU云端切换-v1.0.md`**
>
> 核心结论（不重复展开，详见该文）：
> - 本地 CPU 跑抽帧/轻预处理；云端租赁 GPU 跑 SAM2 传播 / 3DGS 训练。
> - 两路线通过**共享存储（MinIO/云 OSS）**交换产物 URL，不互传大文件流。
> - 前端「计算节点选择器」按任务类型路由；后端 `/nodes/self` 声明 device/gpu/capabilities。
> - **2.0 字段零改动**：matted_url/angle_deg/mask_input_b64/track_ok/name 在双路线下与单节点完全一致。
