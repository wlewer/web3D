# 3DGS 训练算力双路线方案 v1.0（CPU 本地 ↔ GPU 云端切换）

> 生成日期：2026-08-09 | 状态：设计阶段（思路定稿，下午做实例对接）
> 上游契约：`3DGS输入数据契约技术方案-v2.0.md`（G1~G4 合格数据集）、`SAM2抠图能力增强技术方案-v1.2.md`
> 关联目标：`OK-顶级高清 3DGS 模型生成技术方案`（阶段 3+ 训练器落地）
> 本方案定位：**算力调度层**，独立于 2.0 的数据契约，不修改任何 2.0 字段（matted_url/angle_deg/mask_input_b64/track_ok 原样保留）。

---

## 〇、动机与边界

### 0.1 为什么需要"双路线"
- **本机只有 CPU**：OpenCV 抽帧、SAM2 逐帧兜底、轻量预处理在 CPU 上完全够用且零成本。
- **GPU 算力在云端（租赁）**：生成模型训练（3DGS / NeRF / Gaussian 训练器）是显存与算力密集型，必须跑在云端 GPU 实例。
- **两条路线是性能解耦，不是二选一**：
  - CPU 路线 = 数据采集 + 抠图（轻，本地做）
  - GPU 路线 = 模型训练（重，云端做）
- 目标：让前端能在"本地 CPU"与"云端 GPU"之间**按任务类型分流**，SAM2 与设计 2.0 真正发挥价值，不被本地算力卡死。

### 0.2 设计铁律（不破坏既有成果）
1. **不修改 2.0 数据契约**：G1~G4 字段（matted_url / angle_deg / mask_input_b64 / track_ok / name）原样不变。
2. **不修改 2.0 链路**：抽帧→传播→候选→负样本→精修→打包→位姿→掩蔽训练 顺序不变。
3. **本方案只解决"谁在哪个设备上跑"**：算力路由 + 文件在两端可见 + 设备能力声明。
4. **云端 GPU 是"租赁"**：按实例启停，不假设常驻；前端必须能感知节点在线/离线。

### 0.3 核心概念
| 术语 | 含义 |
|------|------|
| **计算节点 (ComputeNode)** | 一个可独立执行任务的后端实例，带 `device` 能力标签（cpu/gpu） |
| **本地节点** | 用户本机运行的后端，device=cpu（当前 `getApiBase()` 指向的实例） |
| **云端 GPU 节点** | 租赁的云服务器，device=gpu（cuda 可用），跑训练与重抠图 |
| **任务类型分流** | 抽帧/轻预处理→本地 CPU；SAM2 传播/训练→云端 GPU |
| **共享存储** | 本地与云端都能读写的对象存储（MinIO/云 OSS），帧与 matted 文件落这里 |

---

## 〇-B、方案前置分析（1.2 + 2.0 体检 + 市面做法 + 逻辑推演）

> 本节是"为什么必须双路线"的完整论证，合并自 1.2 / 2.0 方案体检 + 业界云端 GPU 训练主流范式。设计结论全部落到后文「一~八」。

### 0B.1 1.2 方案（SAM2 抠图）体检：能力已闭环，但算力绑死单机
- **已达标**：五大能力（视频传播 `propagate_in_video`、首帧 prompt、`mask_input` 精修、`neg_points` 负样本、AMG 兜底）全落地；`track_ok`/`matted_url`(RGBA) 字段齐备（⚠️ 注意：当前 `/matting/propagate` 返回的 `mask_input_b64` 恒为 `null`，并非字段缺失，是接口暂未回传该掩码编码，G5 训练入参需另行对接）。
- **瓶颈**：`device = "cuda" if torch.cuda.is_available() else "cpu"` 是**单机自动检测**——本机无 GPU 则 SAM2 传播退化为逐帧（慢 10~50x），且**没有任何"把传播 offload 到别的机器"的出口**。
- **结论**：1.2 的"能力"没问题，"算力位置"是死的。双路线方案要解决的就是这唯一的死点。

### 0B.2 2.0 方案（3DGS 训练器）体检：契约已钉死，但训练必吃 GPU
- **已达标**：G1 数据集打包（images/masks/manifest+colmap）、G2 相机先验（angle_deg→COLMAP 绕 Y 轴解析）、G3 掩蔽训练（mask 加权损失，修正了分母 bug）、G4 可行性闸门（视角≥20 / coverage≥0.05 / track_ok≥0.8）。
- **硬约束**：G3 C++ fork（OpenSplat `input_data.cpp` + `mainLoss`）**必须 CUDA**；即便走"黑底折中路径"，3DGS 训练器本身也是 CUDA-only  workload。
- **结论**：2.0 的"输入数据"在本地 CPU 就能准备好（抽帧+传播兜底+打包），但"训练执行"只能在 GPU 上跑。这正是双路线分工的天然切点：**数据准备在本地，训练在云端**。

### 0B.3 市面云端 GPU 训练模型的主流做法（2025~2026 业界范式）
归纳主流租赁平台（AutoDL / 趋动云 / RunPod / Lambda Labs / 阿里云 PAI / 腾讯云 GN7）与开源 3DGS 训练（OpenSplat / gsplat / nerfstudio）的通用范式：

| 维度 | 业界主流做法 | 对本项目的映射 |
|------|-------------|---------------|
| **实例形态** | 按小时计费的容器实例（镜像预装 CUDA+PyTorch+训练器），用完即销毁 | 云端 GPU 节点 = 临时租赁容器，跑完训练即释放省租金 |
| **数据通路** | **对象存储中转**（S3/OSS/MinIO），本地预处理 → 上传 → 云端拉取训练 → 产物回传 | 本项目用 MinIO（项目已规划 `ObjectStorageService`）作共享存储，双路线交换 URL |
| **训练编排** | 训练脚本以**非交互 CLI / 任务队列**提交（`train.py --data s3://... --output s3://...`），前端只轮询状态 | 后端 `/train/3dgs` 提交任务 + `/train/status` 轮询，复用 1.2 已有的 `pollEndedRef` 轮询机制 |
| **环境可复现** | Docker 镜像 + `requirements`/conda lock，避免"本地能跑云端崩" | 云端节点用统一 Docker 镜像（含 CUDA 12.x + OpenSplat + SAM2），`/nodes/self` 上报版本号供前端校验 |
| **成本治理** | 闲时关机、spot 竞价、显存按需选卡（24G/48G） | 节点选择器显示 vram，训练完自动 offline + 云厂商关机钩子 |
| **断点续训** | 定期 checkpoint 落对象存储，实例崩了从最近 ckpt 恢复 | 训练 ckpt 落共享存储，云端节点可重入 |
| **多卡/分布式** | 单卡不够时 DDP / FSDP，但 3DGS 单卡 24G 通常够（中等场景） | 初期单卡 RTX4090(24G) 即可；预留 `CUDA_VISIBLE_DEVICES` 多卡扩展位 |

**业界共识一句话**：本地做"脏活重活的数据准备"，云端只跑"必须 GPU 的训练"，中间用对象存储解耦——这与本项目双路线思路**完全同构**。

### 0B.4 逻辑推演：为什么是"CPU 本地 + GPU 云端"而非"全本地"或"全云端"
```
       本地 CPU 能做的               必须 GPU 的
       ────────────                ───────────
       抽帧(OpenCV)                 SAM2 视频传播(光流跟踪)
       角度序列生成                 SAM2 重抠图/高精
       轻量预处理                   3DGS/NeRF 训练(CUDA)
       数据打包 G1(IO)             G3 C++ fork 重编译训练
       位姿 G2(纯几何)
```
- **全本地**：训练跑不了（无 CUDA），2.0 价值归零 → ❌
- **全云端**：抽帧/预处理也要付 GPU 小时费，且本地素材上传带宽浪费 → 💰不划算
- **双路线（推荐）**：
  - 本地 CPU 把"数据准备"这 80% 的活零成本做完，产出的 matted_url/angle_deg 已是 2.0 合格输入
  - 只把"训练"这 20% 的重活 offload 到租赁 GPU，按小时计费、用完释放
  - **2.0 字段零改动**，SAM2 与设计 2.0 都发挥真正价值

### 0B.5 双路线的"隐性收益"（不止省钱）
1. **本地不卡**：抽帧/传播兜底在本地，调试体验顺滑，不依赖网络
2. **云端可并发**：多段视频的 2.0 训练可同时提交到不同云端 GPU 节点，缩短总时长
3. **版本解耦**：本地 1.2 抠图版本可慢迭代；云端训练器镜像独立升级，互不影响
4. **合规/隐私**：原始视频留本地，只把"已抠图的中间产物"传云端，降低素材外泄面

### 0B.6 风险映射（双路线特有，单节点无）
| 风险 | 来源 | 对策（落到后文章节） |
|------|------|---------------------|
| 跨节点文件不可见 | 本地 `/static` 云端读不到 | 共享存储 URL，禁本地路径跨节点引用（§4.3） |
| 节点离线（租期到） | 云端按小时销毁 | 前端节点变灰 + 任务回退/提示（§3.4 / §6 验收） |
| 版本不一致 | 本地 1.2 与云端训练器镜像漂移 | `/nodes/self` 上报合同版本号，前端校验（§4.1 / §4.3） |
| 大文件搬运慢 | 素材体积大 | 抽帧直接落共享存储，前端不搬二进制（§4.3 铁律） |
| 租金失控 | 忘了关机 | 训练完自动 offline + 云厂商关机钩子（§4.4） |

> 体检结论：**1.2 能力 + 2.0 契约均已达标，唯一缺口是"算力位置固定、无法 offload"**。双路线方案以最小侵入（只加路由层 + 共享存储 + device 透传）补上这个缺口，与业界范式同构，风险可控。

---

## 一、整体架构（双路线拓扑）

```
┌─────────────────────────────────────────────────────────────────┐
│  前端 (VideoToImgsPage / 训练控制台)                              │
│  ① 计算节点选择器 [本地CPU | 云端GPU]  ② 任务→节点路由表          │
└───────────┬───────────────────────────┬─────────────────────────┘
            │ 抽帧/轻预处理               │ SAM2传播/3DGS训练
            ↓                            ↓
┌───────────────────────┐    ┌──────────────────────────────────┐
│ 本地节点 (CPU)         │    │ 云端 GPU 节点 (租赁, cuda)         │
│ device=cpu             │    │ device=gpu                        │
│ - OpenCV 抽帧          │    │ - SAM2 propagate_in_video          │
│ - 角度序列生成          │    │ - 重抠图(大图/高精)               │
│ - 轻量预处理           │    │ - openSplat / 3DGS 训练器          │
└───────────┬──────────┘    └───────────────┬──────────────────┘
            │                                │
            └──────────┬─────────────────────┘
                       ↓
            ┌──────────────────────────────┐
            │ 共享存储 (MinIO / 云 OSS)      │
            │ frames/  matted/  dataset/    │
            │ models/  (双方都读写)         │
            └──────────────────────────────┘
```

**关键**：本地与云端**不互传大文件流**，而是通过共享存储交换产物 URL。节点只做计算，文件落共享存储，对方按 URL 取。

---

## 二、计算节点能力模型（前端 + 后端共识）

### 2.1 节点描述结构（新增，不碰 2.0 契约）
```jsonc
// ComputeNode（前端 localStorage + 后端 /nodes 返回共用）
{
  "id": "local-cpu",
  "label": "本地 (CPU)",
  "baseUrl": "http://localhost:8000/api/v1",   // 本地后端
  "device": "cpu",                              // cpu | gpu
  "capabilities": ["extract", "matting-light"], // 能接的任务类型
  "online": true,
  "gpu": null
}
{
  "id": "cloud-gpu-01",
  "label": "云端 GPU-A (RTX4090)",
  "baseUrl": "https://gpu01.example.com/api/v1",
  "device": "gpu",
  "capabilities": ["matting-propagate", "train-3dgs", "train-nerf"],
  "online": true,                                // 租赁启停后探活
  "gpu": { "name": "RTX4090", "vram_gb": 24, "cuda": "12.1" }
}
```

### 2.2 任务类型 → 节点默认路由
| 任务 | 默认节点 | 理由 |
|------|----------|------|
| 抽帧 (extract-frames) | 本地 CPU | OpenCV 吃 CPU，无需 GPU，省云端钱 |
| 角度序列生成 | 本地 CPU | 纯计算，CPU 够 |
| SAM2 逐帧兜底 (轻) | 本地 CPU | 单帧 u2net 在 CPU 可接受 |
| SAM2 视频传播 (propagate) | 云端 GPU | 光流跟踪吃算力，GPU 快 10~50x |
| 重抠图/高精 | 云端 GPU | 大图+SAM2 编码重 |
| 3DGS / NeRF 训练 | 云端 GPU | 必选 GPU |
| 数据打包 G1 / 位姿 G2 | 任一（共享存储） | 纯 IO+解析，节点无关 |

> **分流原则**：重算力任务（propagate / train）一律默认云端 GPU；轻任务本地 CPU。
> 用户可在 UI 手动覆盖（例如强制某任务走本地调试）。

---

## 三、前端实现（不破坏现有 getApiBase 机制）

### 3.1 新增：计算节点配置层（独立于 apiConfig）
`src/web-frontend/src/utils/computeNodes.ts`
```ts
// 节点注册表：localStorage 持久化，默认含 local-cpu
export interface ComputeNode {
  id: string; label: string; baseUrl: string;
  device: 'cpu' | 'gpu'; capabilities: string[];
  online: boolean; gpu?: { name: string; vram_gb: number; cuda: string };
}
const KEY = 'web3d_compute_nodes';
const DEFAULT: ComputeNode[] = [
  { id: 'local-cpu', label: '本地 (CPU)', baseUrl: '', device: 'cpu',
    capabilities: ['extract','matting-light'], online: true },
];

export function getNodes(): ComputeNode[] { /* 读 localStorage，无则用 DEFAULT */ }
export function getNode(id: string): ComputeNode | undefined { /* ... */ }
export function saveNode(n: ComputeNode): void { /* upsert */ }
export function setNodeOnline(id: string, online: boolean): void { /* 探活更新 */ }
```

### 3.2 任务路由解析（替代写死的 getApiBase）
`src/web-frontend/src/utils/taskRouter.ts`
```ts
import { getNode, getNodes } from './computeNodes';

// 按任务类型选节点 baseUrl
export function resolveBaseUrl(taskType: 'extract'|'matting-propagate'|'train-3dgs'): string {
  const nodes = getNodes();
  // 默认路由：重任务→gpu 节点，轻任务→cpu 节点
  const want = (taskType === 'extract' || taskType === 'matting-light')
    ? 'cpu' : 'gpu';
  const pick = nodes.find(n => n.online && n.device === want)
            || nodes.find(n => n.online && n.device === (want==='gpu'?'cpu':'gpu')) // 兜底反方向
            || nodes[0];
  return pick.baseUrl; // 空串=同域代理(本地)
}

// 给某个请求绑定节点 base
export function buildNodeUrl(nodeId: string, path: string): string {
  const n = getNode(nodeId);
  const base = n?.baseUrl ?? '';
  return base ? `${base}${path}` : path;
}
```

### 3.3 复用现有 apExtractOrchestration 的改造点
当前 `useExtractOrchestration.ts` 用的是 `getApiBase()`（写死单后端）。改造：
- 抽帧请求：`buildNodeUrl('local-cpu', '/extract-frames')`
- 传播请求：`buildNodeUrl('cloud-gpu-01', '/matting/propagate')`
- **文件可见性**：抽帧产物（frames）写共享存储 → 云端 propagate 按共享 URL 读，无需前端搬文件。

### 3.4 UI 入口（ExtractSettingsPanel / 训练控制台）
- 顶部「计算节点」下拉：本地CPU / 云端GPU-A / 云端GPU-B
- 显示节点 online 状态、GPU 型号/显存
- 「高级」可手动指定每个任务类型的节点（覆盖默认路由）

---

## 四、后端实现（轻量，不碰 2.0 接口语义）

### 4.1 设备能力声明（新增 /nodes/self）
```python
# media.py 或新的 nodes.py
@app.get("/nodes/self")
def node_self():
    import torch
    device = "cuda" if torch.cuda.is_available() else "cpu"
    gpu = None
    if device == "cuda":
        gpu = {"name": torch.cuda.get_device_name(0),
               "vram_gb": torch.cuda.get_device_properties(0).total_memory // (1024**3),
               "cuda": torch.version.cuda}
    return {"id": NODE_ID, "device": device, "gpu": gpu,
            "capabilities": GPU_CAPS if device=="cuda" else CPU_CAPS}
```
> 前端 bootstrap 时调各节点 `/nodes/self` 自动填 capabilities / gpu，减少手填。

### 4.2 device 参数透传（覆盖自动检测）
`/extract-frames`、`/matting/propagate`、`/train/*` 增加可选：
```python
device: str = Form("auto")   # auto | cpu | cuda
```
- `auto`：保持现有 `cuda if available else cpu`
- 显式 `cuda`：云端节点强制走 GPU（即使误装 CPU 版也报错早暴露）
- 显式 `cpu`：本地调试 SAM2 用

### 4.3 共享存储对接（关键前置）
- 后端配置 `SHARED_STORAGE_URL`（MinIO / 云 OSS 兼容 S3）
- 抽帧产物直接写共享存储 `frames/{task_id}/...`，返回**共享 URL** 而非本地 `/static/...`
- 云端节点读共享 URL 做 propagate / train，产物（matted / dataset / model）也回写共享
- **前端按共享 URL 展示**，不关心文件物理位置

### 4.4 云端节点租赁生命周期
| 阶段 | 动作 |
|------|------|
| 启动租赁实例 | 云厂商 API 拉起 GPU 机器，跑后端（带 `device=cuda`） |
| 注册 | 前端「添加节点」填 baseUrl，bootstrap 调 `/nodes/self` 自动识别 gpu |
| 训练 | 任务路由到该节点，产物落共享存储 |
| 释放 | 训练完前端标记 offline / 调云厂商 API 关机，省租金 |

---

## 肆-A、现状底座对齐（避免下午重复设计参数点）

> 本节把"方案设计点"与"项目已实现的代码"逐一对齐。**已具备的底座直接复用，只补缺口**，绝不重新设计已有参数。

### 肆A.1 已具备的底座（✅ 直接复用，勿重造）

| 方案设计点 | 项目现状（已存在） | 复用方式 |
|-----------|------------------|---------|
| 共享存储 MinIO | `backend/app/services/storage_service.py` 已有 `ObjectStorageService`（MinIO 客户端，`upload_file`/`upload_bytes`/`get_model_url`，config 已配 `MINIO_ENDPOINT`/`BUCKET_MODELS`/`BUCKET_THUMBNAILS`） | 直接扩 bucket：`frames/` `matted/` `dataset/`，无需新写存储层 |
| 训练 device 参数 | `generation.py:395` `/opensplat` 已支持 `device: Form("cpu")` + GPU 自动降级（:432 检测 CUDA） | 双路线"选云端节点"即把 `device` 传 `gpu`，**与现有参数完全同构** |
| 真实训练链路 | `generation.py:503-643` 已调 `vendors/openSplat/train_pipeline.py`（COLMAP→openSplat→落盘 `models/opensplat/<uid>.ply`） | 云端 GPU 节点跑同一链路，只改落盘目标为共享存储 |
| 抽帧端点 | `media.py` `/extract-frames` 产出 `angle_deg`+`name(img_001_000deg.jpg)`+`matted_url` | 抽帧始终本地 CPU，产物改落共享存储即可 |
| SAM2 传播端点 | `media.py` `/matting/propagate` + `propagate_in_video` | 云端 GPU 节点跑，读共享 frames/ |
| AI 智能层 | `generation.py` 已接 `vendors/openSplat/ai/`（ai_enabled/early_stop/filter/param_advisor） | 云端训练直接复用，无需改 |
| 前端节点选择器雏形 | `SAM-3D集成方案设计-v1.0.md` 已定义 `ComputeNode{id,type:local\|cloud,capabilities:[gpu]}` | 前端 `computeNodes.ts` 与其模型对齐，不另起字段 |

### 肆A.1.1 前置硬性前提：本地必须装 `segment-anything-2` + 权重（否则验证失真）

> 2026-08-09 补充：下午"P0 验证 CPU 本地链路"的第一道闸门，**不是双路线代码**，而是 SAM2 依赖是否真的装好。装不好，传播会静默回退 rembg/u2net，测到的就不是真正的 SAM2 链路。

**代码事实（media.py 实测）：**
- 权重/配置解析 `_sam2_resolve_model`（:656）按以下顺序找 `sam2.1_hiera_large.pt`：
  1. `backend/models/segment-anything-2/sam2.1_hiera_large.pt`
  2. `~/.cache/segment-anything-2/sam2.1_hiera_large.pt`
  3. `/root/models/segment-anything-2/sam2.1_hiera_large.pt`
- 视频传播 `_sam2_load_video_predictor`（:690）：`import sam2` 失败 → `logger.warning("segment-anything-2 未安装，回退 rembg")` 返回 None；权重未找到 → 同样回退 None。
- 单图 SAM2 `_sam2_load_image_predictor`（:1048）：`import sam2` 失败 → 回退 `_auto_matting_rembg(u2net)`。
- **结论**：`propagate_in_video` 在「未装 sam2 或权重缺失」时**不报错**，而是降级成 rembg 抠图。前端看到的仍是 `matted_url`，但 `track_ok` 会是 `false`（SAM2 真传播时 `track_ok=true`）。⚠️ **实测重要更正**：即便装了 sam2，当前 `/matting/propagate` 返回的 `mask_input_b64` 字段**恒为 null**——它不是 rembg 回退的标志，而是该接口暂未回传 mask 编码。因此判断"真 SAM2 链路"应看 **`track_ok=true` 且 `matted_url` 非空**，而非 `mask_input_b64`。

**P0 验证的最低环境门槛（必须逐条满足）：**
| 检查项 | 命令/路径 | 不满足的后果 |
|--------|-----------|--------------|
| `sam2` 包可 import | `.venv312\Scripts\python.exe -c "import sam2; print(sam2.__file__)"` | 传播/单图 SAM2 全回退 rembg |
| 权重 `sam2.1_hiera_large.pt` 存在 | 上述 3 个路径之一 | 加载失败，回退 rembg |
| 设备自动降级 CPU | `torch.cuda.is_available()` = False → 自动 cpu（:709） | 无需手动设，但需确认没误设 cuda 报错 |
| OpenCV 可用 | `import cv2` | 抽帧直接 HTTP 500 |

> 已提供一键检查脚本：`backend/scripts/check_sam2_env.bat`（同时做 curl 链路验证，见 P0 验证脚本章节）。

### 肆A.2 真实缺口（⚠️ 下午必须补，是方案落地的"卡点"）

| 缺口 | 现状 | 方案补法 | 影响范围 |
|------|------|---------|---------|
| **G1 抽帧产物落本地** | 帧文件写 `uploads/`（本地磁盘），返回本地路径 | 抽帧后 `storage_service.upload_file` 到 `frames/{task_id}/`，返回共享 URL | 双路线"本地抽帧→云端读"的前提 |
| **G2 训练产物落本地** | `result_url = /static-models/opensplat/<uid>.ply`（:643 本地静态） | 训练完 `upload_file` 到 `models/{uid}.ply`，返回 MinIO URL | 云端训练→本地展示的前提 |
| **G3 无 `/nodes/self`** | 后端无节点能力声明端点 | 新增（§4.1），bootstrap 探活 | 前端节点选择器数据来源 |
| **G4 抽帧/训练 base 写死** | 前端 `getApiBase()` 单后端 | 接入 `taskRouter.resolveBaseUrl`（§3.2） | 双路线路由核心 |
| **G5 无 `mask_dir`/`angle_prior` 入参** | `/opensplat` 只收 image 文件，未收 mask/angle | 扩展 `generation.py` 收 `mask_input_b64`+`angle_deg_list`，走 G3 掩蔽 | SAM2 赋能训练（见打通方案 §二） |

### 肆A.3 参数对接铁律（下午逐条核对，防跑偏）
1. `device` 值域锁定 `auto|cpu|cuda`，与 `generation.py:395` / `media.py` 现有定义一致，**不加新值**
2. 共享存储 URL 格式锁定 `http(s)://{MINIO_ENDPOINT}/{bucket}/{object}`，复用 `storage_service` 的 URL 拼法
3. 帧 `name` 锁定 `^\d{3}_\d{3}deg$`（2.0 G2），抽帧/导入/训练三端同一来源，禁止重编号
4. 节点 `id` 锁定 `local-cpu`（本机固定）+ `cloud-gpu-*`(云端动态)，与 `computeNodes.ts` DEFAULT 一致
5. 云端节点 `capabilities` 锁定 `["matting-propagate","train-3dgs"]`，本地锁定 `["extract","matting-light"]`，路由表（§2.2）按此匹配
6. 任何"共享存储改造"必须保留本地 `/static` 兜底（MinIO 未配置时 `storage_service` 已有 Mock 降级），不破坏单节点老用户

---

## 五、与 2.0 契约的衔接（字段不动，仅路由）

```
[本地 CPU] 抽帧 → frames/ (共享存储)  → angle_deg + name(img_001_000deg.jpg)
                                  │
[云端 GPU] /matting/propagate 读 frames/ → matted_url(RGBA) + track_ok（mask_input_b64 当前接口未回传，恒为 null）
                                  │
[共享存储] dataset/ (G1 打包: images/ + masks/ + manifest.json)  ← 2.0 字段原样
                                  │
[云端 GPU] /train/3dgs 读 dataset/ → 3DGS 模型 (G3 掩蔽训练, C++ fork)
```
- **2.0 字段零改动**：matted_url / angle_deg / mask_input_b64 / track_ok / name 完全沿用。
- **唯一新增**：文件从「本地 `/static`」改为「共享存储 URL」，这是传输层变化，不碰契约语义。

---

## 六、下午实例对接 TODO（落地清单，已标注底座复用）

> **执行顺序铁律（避免下午重来）**：先 P0 本地裸跑验证（不碰双路线代码），确认 1.2 在 CPU 上真能产出 2.0 合格数据；再叠加 P1/P2 路由与共享存储；P3 云端实例到位后再接。逐层可独立完成，别在验证本地前先改共享存储（会把本地调试也变复杂）。

### 6.0 P0 本地验证（最高优先，下午第一件事，不依赖任何双路线代码）
1. ⚠️ 跑 `backend/scripts/check_sam2_env.bat` 确认 sam2 包 + 权重就位（见肆A.1.1），否则传播回退 rembg，验证失真。
2. ♻️ 启后端（`.venv312\Scripts\python.exe main.py`），跑 curl 最小链路（脚本内含）：
   - `POST /api/v1/media/extract-frames`（mode=angle, auto_matting=false, max_frames=12）→ 轮询 `GET /tasks/{id}` 确认 `frames[].name` 匹配 `^\d{3}_\d{3}deg$`、含 `angle_deg`
   - `POST /api/v1/media/matting/propagate`（首帧 box prompt）→ 确认返回 `track_ok` / `matted_url`（注意 `mask_input_b64` 当前恒为 null，非回退标志）
3. ✅ 判定标准：`track_ok=true` 且 `matted_url` 非空 → 真 SAM2 链路跑通；若 `track_ok=false` 或 `matted_url` 为空 → 回退 rembg 或传播失败，回头查肆A.1.1。

### 6.1 P1 前端路由（本地可独立完成）
- [ ] ♻️ 新建 `utils/computeNodes.ts`（DEFAULT 含 `local-cpu`）
- [ ] ♻️ 新建 `utils/taskRouter.ts`（`resolveBaseUrl`，device 值域 auto/cpu/cuda 同 generation.py）
- [ ] ⚠️ 改造 `useExtractOrchestration.ts`：抽帧走 local-cpu，propagate 走 cloud-gpu

### 6.2 P2 共享存储（本地可独立完成，但排在 P0 之后）
- [ ] ⚠️ 抽帧产物 `upload_file`→`frames/{task_id}/`（G1），返回共享 URL，保留 `/static` 兜底

### 6.3 P3 云端对接（等实例到位）
- [ ] ⚠️ 新增 `GET /nodes/self` + 云端 docker(device=cuda) + G5 掩蔽训练入参



> 图例：♻️=复用已有底座(肆A.1)  ⚠️=补真实缺口(肆A.2)

- [ ] **前端**
  - [ ] ♻️ 新建 `utils/computeNodes.ts`（节点 CRUD + localStorage，对齐 SAM-3D 的 ComputeNode 模型，DEFAULT 含 `local-cpu`）
  - [ ] ♻️ 新建 `utils/taskRouter.ts`（任务类型→节点路由，§3.2，device 值域 auto/cpu/cuda 同 generation.py）
  - [ ] ⚠️ 改造 `useExtractOrchestration.ts`：抽帧走 local-cpu，propagate 走 cloud-gpu（base 改 `resolveBaseUrl`）
  - [ ] ⚠️ `ExtractSettingsPanel` 加「计算节点」下拉 + 在线状态（bootstrap 调 `/nodes/self`）
  - [ ] ⚠️ OpenSplat 训练页接 `computeNodes`：选云端节点时 `device=gpu` + base 指向云端（复用打通方案 §三）
- [ ] **后端**
  - [ ] ⚠️ 新增 `GET /nodes/self`（device/gpu/capabilities 声明，§4.1）
  - [ ] ♻️ `/extract-frames` `/matting/propagate` 已支持 device？核对 media.py，缺则加 `device` 透传（§4.2）
  - [ ] ⚠️ 共享存储改造：抽帧产物 `upload_file`→`frames/`（G1）、训练产物 `upload_file`→`models/`（G2），返回 MinIO URL，保留 `/static` 兜底（复用 storage_service）
  - [ ] ♻️ `/train/3dgs` = 现有 `/generation/opensplat`（同一链路），仅 base 路由到云端节点，不新建端点
  - [ ] ⚠️ G5：`/generation/opensplat` 扩展收 `mask_input_b64`+`angle_deg_list` → G3 掩蔽（打通方案 §二）
- [ ] **基础设施**
  - [ ] ♻️ MinIO：扩 bucket `frames/` `matted/` `dataset/`（storage_service 已就绪，仅加 ensure_bucket）
  - [ ] ⚠️ 云端 GPU 节点部署后端（docker，device=cuda），注册到前端 bootstrap 探活
  - [ ] ⚠️ 云厂商关机钩子（训练完省租金，§4.4）

---

## 七、风险与对策

| 风险 | 对策 |
|------|------|
| 本地/云端文件不可见 | 强制共享存储，禁本地 `/static` 跨节点引用 |
| 云端节点离线（租期到） | 前端节点选择器标灰，任务路由回退/报错提示 |
| 抽帧(CPU)与训练(GPU)版本不一致 | 节点 `/nodes/self` 上报版本，前端校验兼容性 |
| 大文件上传慢 | 抽帧直接落共享存储，前端不搬二进制；仅传 URL |
| GPU 租金失控 | 训练完自动标记 offline + 云厂商关机钩子 |

---

## 八、验收标准（下午对接完自查）

1. 前端能列出「本地 CPU」+「云端 GPU-A」两个节点，显示 online/gpu 信息。
2. 抽帧任务确实打到本地 CPU 节点，propagate/训练打到云端 GPU 节点。
3. 抽帧产物在共享存储可读，云端 propagate 能消费并回写 matted_url。
4. 2.0 字段（matted_url/angle_deg/mask_input_b64/track_ok）在双路线下与单节点下**完全一致**。
5. 云端 GPU 节点关机后，前端节点变灰，重任务给出明确提示而非静默失败。
6. 一条视频 → 本地抽帧 → 云端 SAM2 传播 → 云端 3DGS 训练 → 模型落共享存储，全链路跑通。

---

## 附录 A：市面云端 GPU 租赁平台对接参考（下午落地选型）

> 仅作接入形态参考，不绑定特定厂商。核心一致点：**容器实例 + 对象存储中转 + 非交互 CLI 训练**。

| 平台 | 形态 | 接入本项目方式 | 适用 |
|------|------|---------------|------|
| **AutoDL / 趋动云**（国内主流） | 按小时容器，预置 CUDA+PyTorch 镜像，Jupyter/SSH | 启实例→`pip install` 后端+OpenSplat→跑后端(带 device=cuda)→前端「添加节点」填 baseUrl | 性价比高，24G 卡约 ¥1-2/时 |
| **RunPod / Lambda Labs**（海外） | 按秒容器，社区镜像丰富 | 同上，注意跨境网络延迟，建议共享存储也放同区域 S3 | 镜像新、卡种多 |
| **阿里云 PAI / 腾讯云 GN7**（企业） | 托管训练任务，无需自管实例 | 提交训练 Job（CLI/SDK），输出落 OSS；前端轮询 `/train/status` | 企业级、合规、贵 |
| **本地多卡服务器**（未来） | 同局域网第二台机器带 GPU | 当作普通 cloud-gpu 节点注册，baseUrl 填内网 IP | 零租赁费，适合长期 |

**统一接入步骤（任一平台通用）：**
1. 租赁/启动 GPU 容器，确认 `nvidia-smi` 可见 CUDA。
2. 容器内拉起本项目后端（Docker 镜像：CUDA12.x + PyTorch + OpenSplat + SAM2），`device` 自动=cuda。
3. 配置 `SHARED_STORAGE_URL` 指向与本地**同一** MinIO/OSS 桶（关键：两端可见）。
4. 前端「计算节点」→「添加节点」填云端 baseUrl → bootstrap 调 `/nodes/self` 自动识别 gpu。
5. 训练完 → 前端标记 offline / 调云厂商 API 关机。

**镜像最小依赖（Dockerfile 要点）：**
```
FROM nvidia/cuda:12.1-runtime
RUN pip install torch --index-url https://pypi.tuna.tsinghua.edu.cn/simple   # 国内镜像(见 china-mirrors 规则)
RUN pip install open-splat sam2 onnxruntime-gpu
COPY backend/ /app && cd /app && uvicorn main:app --host 0.0.0.0 --port 8000
```

**成本估算（参考）：** 一段 24 视角视频 → 本地抽帧(0 元) + 云端 SAM2 传播(~5 分钟) + 云端 3DGS 训练(~20 分钟) ≈ 单卡 24G 跑完 < ¥1。对比"全云端"省掉抽帧/预处理的小时费。

---

## 附录 B：与既有方案的关联索引

- **1.2（SAM2 抠图）**：`SAM2抠图能力增强技术方案-v1.2.md` —— 本方案不改其字段，只把 `propagate` 可 offload 到云端 GPU。
- **2.0（3DGS 训练器）**：`3DGS输入数据契约技术方案-v2.0.md` —— 本方案是其「算力调度补充卷」（见 2.0 第十六节）。G1~G4 字段零改动。
- **SAM-3D 集成**：`docs/02-设计文档/SAM-3D集成方案设计-v1.0.md` 已定义 `ComputeNode`(capabilities:[gpu]) 雏形，本方案与其 `type: local|cloud` 模型对齐，可复用其节点结构。

---

## 玖、实测架构对齐与性能最优对接方案（基于源码实测）

> 2026-08-09 补充：本章不重复「一~八」的设计，而是**把方案文档与项目真实代码逐行对齐后得出的落地结论**。核心一句话：**双路线的底座其实早已以 Docker 镜像的形式存在，文档只差「调度层 + 共享存储 + cuda 镜像构建」三件事；且当前存在一个会让你「选了 GPU 却还在跑 CPU」的隐藏陷阱。**

### 玖.1 真相：执行模型已是容器化，不是本地二进制

实测 `vendors/openSplat/train_pipeline.py`（`_use_gpu()`、命令拼装段）后确认：OpenSplat 训练**不是编译本地二进制**，而是拉起 Docker 镜像——

```python
# train_pipeline.py 真实逻辑（伪代码还原）
if device == "gpu" and _docker_image_exists("opensplat:cuda"):
    cmd = ["docker", "run", "--rm", "--gpus", "all", "opensplat:cuda", "..."]  # 真 CUDA
else:
    cmd = ["docker", "run", "--rm", "opensplat:cpu", "..."]   # ⚠️ 静默降级 CPU
```

也就是说「GPU 路线」在代码里**已实现**，靠 `docker 镜像 + --gpus all` 抽象。你已具备的资产：

| 镜像 | 状态 | 用途 |
|------|------|------|
| `opensplat:cpu` / `colmap:cpu` | ✅ 已构建 | 本机（无 GPU）当前在跑 |
| `opensplat:cuda` / `colmap:cuda` | ❌ **待构建** | 客户 / 云端 GPU 机用 |
| 构建脚本 | `build_gpu_local.sh` + `Dockerfile.base` + `Dockerfile.cuda-local` 齐全 | 见 `docs/06-部署文档/OpenSplat-GPU镜像构建与部署参考-v1.0.md` |

**结论**：「打通」的头号动作不是写调度层，而是把这两组 cuda 镜像构建出来并跑在带 GPU 的机器上。

### 玖.2 当前三处阻断点（必须逐个消除）

| # | 阻断点 | 现状 | 后果 |
|---|--------|------|------|
| 1 | **cuda 镜像未构建** | `opensplat:cuda` / `colmap:cuda` 不存在 | 前端选 GPU，实际 silently 跑 CPU（见玖.1 降级分支） |
| 2 | **双检查不匹配陷阱（最阴）** | `generation.py:_detect_gpu()` 驱动 UI 显示「GPU 可用」；`train_pipeline.py:_use_gpu()` **真正决定** `--gpus all`，基于「cuda 镜像是否存在」 | 镜像没构建时，UI 告诉你 `available=True`，训练却静默降级 CPU → **双路线形同虚设** |
| 3 | **共享存储未接训练产物** | opensplat 产物现写本地 `/static-models/...`；`storage_service.py`（对象存储）虽存在但**没用于训练产物** | 文档 §4.3 的 MinIO 前置**尚未落地**；「云端 GPU 节点」跨机读不到文件 |

> 注：文档「前端节点选择器 / `/nodes/self` / taskRouter」那套调度层**均未实现**，属增量；但「算力能否真正用上 GPU」取决于玖.2 的 1+2，而非调度层。

### 玖.3 怎样对接性能最高 —— 两种拓扑，二选一

**方案 A：同机 GPU（最简、性能即时到账）⭐ 推荐起步**
- 把后端 + `opensplat:cuda` 镜像都跑在**同一台带 GPU 的机器**（本地加装 GPU，或租一台 GPU 云主机直接跑后端）。
- 无需 MinIO、无需节点路由。只要 cuda 镜像存在 + 装 `nvidia-container-toolkit` → `_use_gpu` 返 True → 真 CUDA 训练（**10～50×**）。
- 数据准备（抽帧 / COLMAP CPU 特征 / 位姿）留 cpu 镜像免费跑，只把训练 + SAM2 传播发 GPU。
- **适用**：你有一台带 GPU 的机器、且数据也在那。性价比与复杂度最优。

**方案 B：远端 GPU 节点 + 共享存储（文档设计，按小时租卡）**
- 后端在本地 CPU 机；GPU 镜像跑在另一台（租赁）GPU 机；frame / matted / ply 走对象存储交换。
- 必做：opensplat 产物从 `/static-models` 改成共享 URL（接 `storage_service.py`）；可选做 `computeNodes.ts` + `taskRouter.ts` + `/nodes/self` 给 UI 节点选择。
- **适用**：本地长期无 GPU、想「训练完就释放省租金」。

> **选型建议**：先方案 A 打通性能（半天），验证 GPU 真生效 + 真精修分钟级；等真要规模化 / 租卡时再上方案 B 的 MinIO。**不要一上来就搭 MinIO + 节点路由**——那是为「远程租卡」服务的，本地有 GPU 时纯属过度工程。

### 玖.4 性能最大化 6 条（不论选哪个方案）

1. **CUDA 架构参数必须匹配目标卡**：构建 cuda 镜像时 `CMAKE_CUDA_ARCHITECTURES` 脚本写死 `86`（Ampere RTX30/40）；**T4=75、A100=80、4090=89**。错配 = 跑不了或极慢。最容易踩的坑。
2. **训练保持全分辨率**：refine 用 `--num-downscales 0`，GPU 下 30000 iters 才几分钟~十几分钟（CPU 要 4～5h @7000）。
3. **refine 也跑 GPU 镜像**：接「3DGS迭代精修落地执行方案-v1.2」的 P0-1/P0-2（陷阱 A/B 修正），「每次迭代真实精修」从数小时降到**数分钟**——这正是「真实存在的精修」。
4. **只把重活发 GPU**：抽帧 / 打包 / 位姿留 CPU（免费），propagate(SAM2) + train 发 GPU（各 10～50×）。
5. **方案 B 跨节点最小化搬运**：传压缩 dataset tarball 到 GPU 机，回传仅 final `.ply`，别反复传原帧。
6. **SAM2 同样需 cuda 镜像 / 同镜像内**才能吃到 10～50×，确认 propagate 路径也走 GPU 镜像。

### 玖.5 对 v1.0 文档两处纠偏（避免被旧表述带偏）

1. **纠偏 §0B.2 / 一**：文档把「双路线」当成「两个后端实例 + MinIO」。实际上代码已用 **docker 镜像 + `--gpus all` 抽象了 GPU**——你**不需要**两个后端实例，只需要 (a) cuda 镜像构建好 (b) docker daemon 指向的宿主机有 GPU。GPU 在本机还是云端，**只是 docker host 在哪**。所以「有 GPU 的机器直接同机跑（方案 A）」就是最优；只有 GPU 在另一台机器时才必须上 MinIO（方案 B）。
2. **纠偏 §0B.2「G3 C++ fork 必须 CUDA 否则训练跑不了」**：不准确。fork 在 cpu / cuda 镜像里**都能跑**，CPU 只是慢，不是不能跑。精确说法应为：「CPU 能跑但不划算」。

### 玖.6 落地顺序 checklist（打通双路线）

1. 在带 GPU 的机器上 `bash build_gpu_local.sh` 构建 `opensplat:cuda` + `colmap:cuda`（需 `D:/docker` 的 CUDA deb + libtorch cu121；或客户 GPU 机联网构建）。**填对 `CMAKE_CUDA_ARCHITECTURES`**（玖.4-1）。
2. 装 `nvidia-container-toolkit`，验证 `docker run --rm --gpus all opensplat:cuda nvidia-smi` 出卡。
3. **消掉双检查陷阱（玖.2-2）**：让 `_detect_gpu()` 与 `_use_gpu()` 共用一套判断——选 GPU 时若 cuda 镜像缺失就**明确报错**，而非静默降级 CPU。这是「双路线真生效」的开关。
4. 选方案 A 同机 / 方案 B 远端 + MinIO（按玖.3 决策）。
5. 接 v1.2 的 P0-1/P0-2 + GPU refine → 真精修分钟级（玖.4-3）。

> 优先级铁律：**先打通 GPU 真生效（玖.6 1~3），再谈 MinIO / 节点路由**。把共享存储 / 调度层排在 GPU 验证之后，避免「调度写得再漂亮，底层还在跑 CPU」的本末倒置。
- **Node.js 转换服务**：`docs/02-设计文档/官方开源代码替换设计方案-v1.0.md` —— 格式转换(splat-transform)也是 GPU 友好任务，未来可同样注册为 cloud-gpu 节点。

