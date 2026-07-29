# SAM 3D 集成方案设计 v1.0

> **文档状态**: 方案设计阶段  
> **创建日期**: 2026-07-21  
> **关联项目**: [SAM 3D Objects](https://github.com/facebookresearch/sam-3d-objects) | [SAM 3D Body](https://github.com/facebookresearch/sam-3d-body)  
> **目标**: 将 SAM 3D Objects 和 SAM 3D Body 集成为第 9、10 个 3D 生成引擎

---

## 一、战略定位

### 1.1 为什么需要 SAM 3D

| 维度 | 现有 8 引擎覆盖 | SAM 3D 补齐 |
|------|-----------------|-------------|
| 输入方式 | 整图→3D（混元/通义/Gamba） | **图片+掩码→3D**（只重建选中物体） |
| 多物体场景 | ❌ 不支持 | ✅ 单图同时重建多个物体，保留空间布局 |
| 人体重建 | ❌ 完全空白 | ✅ 单图→全身人体网格（含手脚细节） |
| 人物联合 | ❌ 不支持 | ✅ 人+物放在同一 3D 坐标系 |
| 部署方式 | 50%依赖云端API（混元/通义） | ✅ **开源权重，可本地部署，零API费用** |
| 输出格式 | GLB为主，Gamba输出.ply | ✅ **Objects直接输出.ply高斯泼溅**，和现有渲染管线无缝衔接 |
| 质量策略 | API内建 | ✅ 人类偏好训练（Human Preference Training），复杂场景SOTA |

### 1.2 互补关系（非重叠）

```
现有引擎分工：
  混元3D    → 云端快速（10s），GLB输出，中文场景最优
  通义3D    → 云端高质（30s），GLB输出，阿里生态
  TRELLIS.2 → 本地高质（120s），GLB+纹理，8GB VRAM
  Gamba     → 本地极速（50ms），.ply输出，1.5GB VRAM
  TripoSR   → 本地快速（1s），GLB输出，2GB VRAM
  SF3D      → 本地高质（30s），GLB+纹理
  InstantMesh → 本地中速（10s），.obj输出
  ImageToSTL → 本地专用，.stl输出

SAM 3D 新增：
  SAM 3D Objects → 分割式重建，.ply输出，多物体场景，16GB VRAM
  SAM 3D Body    → 人体重建，.glb输出，人+物联合，12GB VRAM
```

**结论：SAM 3D 不替代任何现有引擎，而是填补"分割式重建"和"人体重建"两个战略空白。**

---

## 二、技术分析

### 2.1 SAM 3D Objects 核心能力

| 特性 | 详情 |
|------|------|
| 输入 | 单张 RGB 图片 + 可选的物体掩码（mask） |
| 输出 | 3D 高斯泼溅 `.ply` 文件（可直接用于 Spark/Aholo 渲染） |
| 架构 | ViT 编码器-解码器（基于 SAM 分割模型扩展） |
| 多物体 | 一张图可同时重建多个物体，保留物体间空间关系 |
| 纹理 | 自动从图片提取纹理映射到高斯泼溅 |
| 抗遮挡 | 对遮挡、杂乱背景、小物体、异常姿态鲁棒 |
| 人类偏好训练 | 基于人类反馈的质量优化 |
| 与 Body 联合 | 可将人和物对齐到同一坐标系 |

**两种骨干网络：**
- `SAM3D-ViT-H` → 高精度，~16GB VRAM
- `SAM3D-ViT-L` → 轻量级，~12GB VRAM

### 2.2 SAM 3D Body 核心能力

| 特性 | 详情 |
|------|------|
| 输入 | 单张 RGB 图片 |
| 输出 | 3D 人体网格 `.glb`（全身含手部脚部细节） |
| 参数化表示 | MHR (Momentum Human Rig) — 骨骼+表面分离 |
| 交互式重建 | 支持关键点/掩码提示引导重建 |
| 骨干网络 | DINOv3-H+ (~14GB VRAM) 或 ViT-H (~12GB VRAM) |
| 与 Objects 联合 | 共享空间参考系，人+物对齐 |

### 2.3 技术栈对比

| 技术点 | SAM 3D Objects | SAM 3D Body | 现有引擎参考 |
|--------|---------------|-------------|-------------|
| 框架 | PyTorch 2.x | PyTorch 2.x | TRELLIS.2 (PyTorch) |
| 推理优化 | TorchScript/TensorRT可选 | ONNX可选 | Gamba (ONNX) |
| License | SAM License (Meta) | SAM License (Meta) | 需确认商用 |
| 权重分发 | GitHub Releases / HuggingFace | GitHub Releases | 类似 TRELLIS.2 |
| 官方Demo | Gradio | Gradio | 可参考 TRELLIS.2 集成方式 |

---

## 三、架构集成设计

### 3.1 整体数据流

```
用户上传图片
     │
     ├──→ SAM 3D Objects (物体模式)
     │       │
     │       ├── 1. 图片预处理 (resize→1024, normalize)
     │       ├── 2. SAM 分割 (可选: 用户提供 mask 则跳过)
     │       ├── 3. ViT 编码 → 3D 解码
     │       ├── 4. 高斯泼溅优化 (densify/prune)
     │       └── 5. 输出 → .ply + camera_params.json
     │
     ├──→ SAM 3D Body (人体模式)
     │       │
     │       ├── 1. 图片预处理
     │       ├── 2. 人体检测 + 关键点提取
     │       ├── 3. MHR 参数回归
     │       ├── 4. 表面网格重建
     │       └── 5. 输出 → .glb (带骨骼)
     │
     └──→ 联合模式 (人+物)
             │
             ├── Body 先重建人体
             ├── Objects 以人体为参考重建物体
             ├── 物体坐标对齐到人体坐标系
             └── 输出 → human.glb + objects.ply + scene_alignment.json
```

### 3.2 在现有架构中的位置

```
backend/app/services/generation/
├── hunyuan3d_service.py       # 已有: 混元3D
├── hunyuan3d_cloud_service.py # 已有: 混元3D云端
├── tongyi3d_cloud_service.py  # 已有: 通义3D
├── trellis2_service.py        # 已有: TRELLIS.2
├── gamba_service.py           # 已有: Gamba
├── triposr_service.py         # 已有: TripoSR
├── sf3d_service.py            # 已有: SF3D
├── instantmesh_service.py    # 已有: InstantMesh
├── imagetostl_service.py     # 已有: ImageToSTL
├── sam3d_objects_service.py  # 🆕 SAM 3D Objects
│   ├── class SAM3DObjectsConfig    # 生成参数
│   ├── class SAM3DObjectsService   # 本地推理
│   └── class SAM3DObjectsHFService # HuggingFace API（可选快速接入）
├── sam3d_body_service.py      # 🆕 SAM 3D Body
│   ├── class SAM3DBodyConfig       # 生成参数
│   ├── class SAM3DBodyService      # 本地推理
│   └── class SAM3DBodyHFService    # HuggingFace API
└── sam3d_joint_service.py     # 🆕 联合模式
    └── class SAM3DJointService     # 人物联合重建
```

### 3.3 服务容器化架构

```
docker-compose-sam3d.yml

sam3d-objects:           # SAM 3D Objects 推理容器
  image: sam3d-objects:latest
  ports: ["7862:7862"]   # Gradio API
  volumes:
    - ./models/sam3d-objects:/app/checkpoints
    - ./uploads/sam3d-objects:/app/outputs
  deploy:
    resources:
      reservations:
        devices:
          - driver: nvidia
            count: 1
            capabilities: [gpu]
  environment:
    - MODEL_SIZE=vit_h    # or vit_l
    - CUDA_VISIBLE_DEVICES=0

sam3d-body:              # SAM 3D Body 推理容器
  image: sam3d-body:latest
  ports: ["7863:7863"]
  volumes:
    - ./models/sam3d-body:/app/checkpoints
    - ./uploads/sam3d-body:/app/outputs
  environment:
    - BACKBONE=dinov3_h   # or vit_h
    - CUDA_VISIBLE_DEVICES=1  # 建议另一张GPU
```

---

## 四、后端实现方案

### 4.1 数据库扩展

```sql
-- 扩展模型格式枚举（如果还没包含 human_mesh）
ALTER TYPE model_format ADD VALUE IF NOT EXISTS 'human_mesh';

-- 引擎名称预设（用于 generation_engine 字段）
-- sam3d_objects, sam3d_body, sam3d_joint

-- 新增: SAM 3D 任务记录表
CREATE TABLE sam3d_tasks (
    id VARCHAR(36) PRIMARY KEY DEFAULT gen_random_uuid(),
    uid VARCHAR(64) NOT NULL UNIQUE,          -- 任务UID（前端轮询用）
    task_type VARCHAR(20) NOT NULL,           -- objects | body | joint
    image_path VARCHAR(500) NOT NULL,         -- 原始图片路径
    mask_path VARCHAR(500),                   -- 掩码图片路径（可选）
    output_path VARCHAR(500),                 -- 输出文件路径
    status VARCHAR(20) NOT NULL DEFAULT 'pending',  -- pending|processing|completed|failed
    progress FLOAT DEFAULT 0,                 -- 0-100 进度
    error_message TEXT,                       -- 错误信息
    config_json JSONB,                        -- 生成参数（JSON）
    result_json JSONB,                        -- 结果元数据（JSON）
    created_by VARCHAR(36) REFERENCES users(id),
    created_at TIMESTAMPTZ DEFAULT NOW(),
    completed_at TIMESTAMPTZ,
    INDEX idx_sam3d_uid (uid),
    INDEX idx_sam3d_status (status),
    INDEX idx_sam3d_type (task_type)
);
```

### 4.2 核心服务类接口设计

```python
# sam3d_objects_service.py - 标准服务接口

class SAM3DObjectsConfig:
    """SAM 3D Objects 生成参数"""
    def __init__(
        self,
        model_size: str = "vit_h",       # vit_h | vit_l
        seed: int = 42,
        guidance_scale: float = 3.0,
        num_inference_steps: int = 50,
        output_resolution: int = 512,    # 高斯泼溅分辨率
        enable_mask: bool = True,        # 启用自动分割
        remove_background: bool = True,  # 去背景预处理
        densify_iterations: int = 2,     # 高斯优化迭代次数
    ): ...

class SAM3DObjectsService:
    """SAM 3D Objects 生成服务 - 遵循统一接口规范"""
    
    HF_MODEL = "facebook/sam-3d-objects"
    DOCKER_PORT = 7862
    OUTPUT_FORMAT = "ply"
    ENGINE_NAME = "sam3d_objects"
    ENGINE_DISPLAY = "SAM 3D Objects"
    UID_PREFIX = "sam3dobj_"

    def __init__(
        self,
        mode: str = "local",             # local | docker | huggingface
        docker_url: str = "",
        hf_token: str = "",
        model_path: str = "./models/sam3d-objects",
        device: str = "cuda",
        timeout: int = 300,
    ): ...

    async def generate_from_image(
        self,
        image_path: str,
        mask_path: Optional[str] = None,   # 🆕 掩码输入（与现有引擎的差异）
        config: SAM3DObjectsConfig = None,
        progress_callback: Optional[Callable] = None,
    ) -> Dict[str, Any]:
        """
        标准接口：图片 → 3D 高斯泼溅
        
        Returns:
            {
                "uid": "sam3dobj_xxx",
                "status": "processing",
                "output_path": "/uploads/sam3d-objects/xxx.ply",
                "preview_path": "/uploads/sam3d-objects/xxx_preview.webp",
                "camera_params": {"p": [x,y,z], "a": [p,y,r], "d": dist, "f": fov},
                "metadata": {
                    "num_gaussians": 12345,
                    "num_objects": 3,       # 检测到的物体数
                    "objects": [...],       # 每个物体的描述
                    "generation_time": 15.2
                }
            }
        """
        ...

    async def check_status(self, uid: str) -> Dict[str, Any]:
        """查询生成状态（统一接口）"""
        ...

    async def wait_for_completion(
        self, uid: str, max_wait_time: float = 300.0
    ) -> str:
        """等待生成完成，返回输出文件路径"""
        ...

    async def _preprocess_image(self, image_path: str) -> str:
        """图片预处理：resize、去背景"""
        ...

    async def _run_inference(
        self, processed_image: str, mask: Optional[str], config
    ) -> Dict:
        """执行 SAM 3D 推理核心"""
        ...

    async def _postprocess_gaussians(
        self, raw_output: Dict, config
    ) -> str:
        """后处理：densify、prune、导出.ply"""
        ...
```

```python
# sam3d_body_service.py - 标准服务接口

class SAM3DBodyService:
    """SAM 3D Body 生成服务"""
    
    HF_MODEL = "facebook/sam-3d-body"
    DOCKER_PORT = 7863
    OUTPUT_FORMAT = "glb"
    ENGINE_NAME = "sam3d_body"
    ENGINE_DISPLAY = "SAM 3D Body"
    UID_PREFIX = "sam3dbody_"

    async def generate_from_image(
        self,
        image_path: str,
        prompt_type: str = "auto",       # auto | keypoints | mask
        prompts: Optional[List[Dict]] = None,  # 🆕 交互式提示点
        config: SAM3DBodyConfig = None,
        progress_callback = None,
    ) -> Dict[str, Any]:
        """
        Returns:
            {
                "uid": "sam3dbody_xxx",
                "status": "processing",
                "output_path": "/uploads/sam3d-body/xxx.glb",
                "preview_path": "/uploads/sam3d-body/xxx_preview.webp",
                "metadata": {
                    "height_cm": 175.3,
                    "num_vertices": 24000,
                    "num_faces": 48000,
                    "skeleton_joints": 24,
                    "has_hands": true,
                    "has_feet": true,
                }
            }
        """
        ...
```

```python
# sam3d_joint_service.py - 联合模式

class SAM3DJointService:
    """人+物联合重建服务"""
    
    def __init__(
        self,
        objects_service: SAM3DObjectsService,
        body_service: SAM3DBodyService,
    ): ...

    async def generate_joint(
        self,
        image_path: str,
        progress_callback = None,
    ) -> Dict[str, Any]:
        """
        联合重建流程:
        1. Body 先重建人体 → human.glb
        2. Objects 以人体为anchor重建物体 → objects.ply
        3. 对齐坐标系 → scene.json
        4. 打包返回
        
        Returns:
            {
                "uid": "sam3djoint_xxx",
                "human_path": "...",
                "objects_path": "...",
                "alignment": {...},
                "combined_scene": "...",  # 组合场景文件
            }
        """
        ...
```

### 4.3 API 路由扩展

```python
# backend/app/api/v1/generation.py 新增路由

# === SAM 3D Objects ===

@router.post("/generate/sam3d-objects")
async def generate_sam3d_objects(
    image: UploadFile = File(...),
    mask: Optional[UploadFile] = File(None),  # 🆕 可选的掩码图
    model_size: str = Form("vit_h"),
    seed: int = Form(42),
    background_tasks: BackgroundTasks = None,
    db: AsyncSession = Depends(get_db),
):
    """
    SAM 3D Objects 生成接口
    - 支持上传 mask 图片进行分割式重建
    - 自动分割模式（不传mask时）
    """
    ...

@router.post("/generate/sam3d-body")
async def generate_sam3d_body(
    image: UploadFile = File(...),
    backbone: str = Form("dinov3_h"),
    prompt_points: Optional[str] = Form(None),  # JSON: [{"x":100,"y":200,"label":1}]
    seed: int = Form(42),
    background_tasks: BackgroundTasks = None,
    db: AsyncSession = Depends(get_db),
):
    """
    SAM 3D Body 生成接口
    - 支持交互式关键点提示
    """
    ...

@router.post("/generate/sam3d-joint")
async def generate_sam3d_joint(
    image: UploadFile = File(...),
    seed: int = Form(42),
    background_tasks: BackgroundTasks = None,
    db: AsyncSession = Depends(get_db),
):
    """
    SAM 3D 联合生成接口
    - 同时重建人体+物体
    - 输出对齐的场景
    """
    ...

# === 状态查询扩展 ===

# 在 /status/{uid} 中新增分支:
elif uid.startswith("sam3dobj_"):
    service = get_sam3d_objects_service()
elif uid.startswith("sam3dbody_"):
    service = get_sam3d_body_service()
elif uid.startswith("sam3djoint_"):
    service = get_sam3d_joint_service()

# === 下载扩展 ===

# 在 /download/{uid} 中新增分支:
elif uid.startswith("sam3dobj_"):
    # 查找 .ply 文件
    output_dir = Path(f"./uploads/sam3d-objects/{uid}")
    for f in output_dir.glob("*.ply"):
        return FileResponse(str(f), media_type="application/octet-stream", filename=f.name)
elif uid.startswith("sam3dbody_"):
    # 查找 .glb 文件
    output_dir = Path(f"./uploads/sam3d-body/{uid}")
    for f in output_dir.glob("*.glb"):
        return FileResponse(str(f), media_type="model/gltf-binary", filename=f.name)
elif uid.startswith("sam3djoint_"):
    # 返回 zip 打包的场景文件
    ...
```

### 4.4 服务注册 (Factory Pattern)

```python
# backend/app/services/generation/__init__.py 新增

_sam3d_objects_service: Optional[SAM3DObjectsService] = None
_sam3d_body_service: Optional[SAM3DBodyService] = None
_sam3d_joint_service: Optional[SAM3DJointService] = None

def get_sam3d_objects_service() -> SAM3DObjectsService:
    global _sam3d_objects_service
    if _sam3d_objects_service is None:
        _sam3d_objects_service = SAM3DObjectsService(
            mode=os.getenv("SAM3D_OBJECTS_MODE", "local"),
            model_path=os.getenv("SAM3D_OBJECTS_MODEL_PATH", "./models/sam3d-objects"),
            device=os.getenv("SAM3D_DEVICE", "cuda"),
        )
    return _sam3d_objects_service

def get_sam3d_body_service() -> SAM3DBodyService:
    global _sam3d_body_service
    if _sam3d_body_service is None:
        _sam3d_body_service = SAM3DBodyService(
            mode=os.getenv("SAM3D_BODY_MODE", "local"),
            model_path=os.getenv("SAM3D_BODY_MODEL_PATH", "./models/sam3d-body"),
            device=os.getenv("SAM3D_DEVICE", "cuda"),
        )
    return _sam3d_body_service

def get_sam3d_joint_service() -> SAM3DJointService:
    global _sam3d_joint_service
    if _sam3d_joint_service is None:
        _sam3d_joint_service = SAM3DJointService(
            objects_service=get_sam3d_objects_service(),
            body_service=get_sam3d_body_service(),
        )
    return _sam3d_joint_service
```

### 4.5 配置扩展 (.env)

```bash
# ============ SAM 3D 配置 ============

# SAM 3D Objects
SAM3D_OBJECTS_MODE=local           # local | docker | huggingface
SAM3D_OBJECTS_MODEL_PATH=./models/sam3d-objects
SAM3D_OBJECTS_MODEL_SIZE=vit_h     # vit_h (高精度) | vit_l (轻量)
SAM3D_OBJECTS_DOCKER_URL=http://localhost:7862
SAM3D_OBJECTS_HF_TOKEN=hf_xxxxx
SAM3D_OBJECTS_TIMEOUT=300          # 5分钟超时

# SAM 3D Body
SAM3D_BODY_MODE=local
SAM3D_BODY_MODEL_PATH=./models/sam3d-body
SAM3D_BODY_BACKBONE=dinov3_h       # dinov3_h | vit_h
SAM3D_BODY_DOCKER_URL=http://localhost:7863
SAM3D_BODY_HF_TOKEN=hf_xxxxx

# 共用
SAM3D_DEVICE=cuda                  # cuda | cpu
SAM3D_UPLOAD_DIR=./uploads
```

### 4.6 双厂商配置扩展

```python
# backend/app/config.py 新增

# SAM 3D 生成配置（与混元/通义并列）
sam3d_config = {
    "enabled": os.getenv("SAM3D_ENABLED", "true").lower() == "true",
    "objects": {
        "model_size": os.getenv("SAM3D_OBJECTS_MODEL_SIZE", "vit_h"),
        "timeout": int(os.getenv("SAM3D_OBJECTS_TIMEOUT", "300")),
    },
    "body": {
        "backbone": os.getenv("SAM3D_BODY_BACKBONE", "dinov3_h"),
    },
}

# 引擎元数据（前端展示用）
GENERATION_ENGINES = {
    # ... 现有8个引擎 ...
    "sam3d_objects": {
        "id": "sam3d_objects",
        "name": "SAM 3D Objects",
        "vendor": "Meta (Facebook Research)",
        "type": "local",                    # local | cloud
        "input": ["image", "mask"],         # 支持掩码输入
        "output": "ply",                    # 高斯泼溅
        "specialty": "segmented_reconstruction",
        "vr_ram": "16GB (vit_h) / 12GB (vit_l)",
        "speed": "15-60s per object",
        "icon": "🎯",
        "description": "分割式3D重建，支持多物体场景，输出高斯泼溅",
    },
    "sam3d_body": {
        "id": "sam3d_body",
        "name": "SAM 3D Body",
        "vendor": "Meta (Facebook Research)",
        "type": "local",
        "input": ["image", "keypoints"],
        "output": "glb",
        "specialty": "human_reconstruction",
        "vr_ram": "14GB (dinov3_h) / 12GB (vit_h)",
        "speed": "20-40s per person",
        "icon": "🧑",
        "description": "单图人体3D重建，含手脚细节，支持骨骼绑定",
    },
    "sam3d_joint": {
        "id": "sam3d_joint",
        "name": "SAM 3D Joint",
        "vendor": "Meta (Facebook Research)",
        "type": "local",
        "input": ["image"],
        "output": "glb+ply",               # 组合输出
        "specialty": "human_object_joint",
        "vr_ram": "24GB (需要两张GPU或单张高端卡)",
        "speed": "40-80s per scene",
        "icon": "🎬",
        "description": "人+物联合重建，同一3D场景对齐",
    },
}
```

---

## 五、前端实现方案

### 5.1 引擎选择器扩展

```typescript
// src/web-frontend/src/showcase/utils/engineSelector.ts

// 格式映射新增
case 'ply':
case 'splat':
    // 如果 metadata 标记为 sam3d 生成的 .ply，自动选 Spark
    return modelTransform ? 'spark' : 'spark';  // .ply → Spark 渲染

// SAM 3D Body 输出的 .glb 带骨骼
case 'glb':
case 'gltf':
    if (input.metadata?.engine === 'sam3d_body') {
        // 人体模型可能需要在 Threepipe 中渲染（支持骨骼动画）
        return 'threepipe';
    }
    return 'threepipe';
```

### 5.2 画廊卡片扩展

```tsx
// src/web-frontend/src/pages/Gallery/GalleryPage.tsx

// GalleryHoverCard 已支持悬停加载，SAM 3D 模型自动适配

// 新增: SAM 3D 模型徽章
const SAM3DBadge = ({ engine }: { engine: string }) => {
  const badges: Record<string, { icon: string; label: string; color: string }> = {
    sam3d_objects: { icon: '🎯', label: 'SAM 3D Objects', color: '#8b5cf6' },
    sam3d_body: { icon: '🧑', label: 'SAM 3D Body', color: '#ec4899' },
    sam3d_joint: { icon: '🎬', label: 'SAM 3D Joint', color: '#f59e0b' },
  };
  const b = badges[engine];
  if (!b) return null;
  return (
    <span className="sam3d-badge" style={{ background: b.color }}>
      {b.icon} {b.label}
    </span>
  );
};
```

### 5.3 生成页面扩展

```tsx
// 生成页面引擎选择区新增 "本地开源引擎" 分组

<EngineGroup title="本地开源引擎">
  {/* 已有 */}
  <EngineCard id="trellis2" name="TRELLIS.2" icon="🔮" ... />
  <EngineCard id="gamba" name="Gamba" icon="⚡" ... />
  
  {/* 🆕 SAM 3D 系列 */}
  <EngineCard 
    id="sam3d_objects" 
    name="SAM 3D Objects" 
    icon="🎯"
    description="分割式3D重建，支持多物体"
    badge="Meta"
    badgeColor="#8b5cf6"
  />
  <EngineCard 
    id="sam3d_body" 
    name="SAM 3D Body" 
    icon="🧑"
    description="单图人体3D重建"
    badge="Meta"
    badgeColor="#ec4899"
  />
  <EngineCard 
    id="sam3d_joint" 
    name="SAM 3D Joint" 
    icon="🎬"
    description="人+物联合重建"
    badge="联合模式"
    badgeColor="#f59e0b"
  />
</EngineGroup>

// SAM 3D Objects 特有：掩码上传区
{sam3dObjectsSelected && (
  <MaskUploadZone
    onMaskUpload={handleMaskUpload}
    hint="可选：上传掩码图以指定重建目标物体。不传则自动分割。"
  />
)}

// SAM 3D Body 特有：关键点提示
{sam3dBodySelected && (
  <KeypointPromptEditor
    image={uploadedImage}
    onPointsChange={handleKeypointsChange}
    hint="点击图片添加关键点引导人体重建（可选）"
  />
)}
```

---

## 六、GPU 资源规划

### 6.1 显存需求

| 模式 | 引擎 | 模型 | 最低VRAM | 推荐VRAM |
|------|------|------|----------|----------|
| 物体重建 | SAM 3D Objects | ViT-H | 16 GB | 24 GB (RTX 4090) |
| 物体重建 | SAM 3D Objects | ViT-L | 12 GB | 16 GB (RTX 4080) |
| 人体重建 | SAM 3D Body | DINOv3-H+ | 14 GB | 20 GB |
| 人体重建 | SAM 3D Body | ViT-H | 12 GB | 16 GB |
| 联合模式 | Objects+Body | ViT-H+VIT-H | 24 GB | 32 GB (A6000) |

### 6.2 部署策略

```
策略A: 单卡复用（开发/演示环境）
┌─────────────────────────────────┐
│  RTX 4090 (24GB VRAM)           │
│  ├── SAM 3D Objects (ViT-L)     │  ← 轻量模式，12GB
│  ├── SAM 3D Body (ViT-H)        │  ← 12GB
│  └── 其他服务（空闲时）          │
│  总计: ~24GB ✓                  │
└─────────────────────────────────┘

策略B: 双卡分离（生产环境推荐）
┌─────────────────┐ ┌─────────────────┐
│ GPU 0: RTX 4090 │ │ GPU 1: RTX 4090 │
│ SAM 3D Objects  │ │ SAM 3D Body     │
│ (ViT-H, 16GB)   │ │ (DINOv3-H,14GB) │
│ 可同时处理       │ │ 可同时处理      │
└─────────────────┘ └─────────────────┘

策略C: 先用 HuggingFace API 快速接入（零GPU投入）
  → 后续再迁移到本地部署
```

### 6.3 推理吞吐量

| 引擎 | 单次推理时间 | 并发能力 | 日处理量(单卡) |
|------|-------------|----------|---------------|
| SAM 3D Objects (ViT-H) | 15-60s | 串行 | ~1,440 个物体 |
| SAM 3D Objects (ViT-L) | 10-40s | 串行 | ~2,160 个物体 |
| SAM 3D Body (DINOv3-H) | 20-40s | 串行 | ~2,160 人 |
| SAM 3D Joint | 40-80s | 串行 | ~1,080 场景 |

> 注：目前推理是串行的（一次一个任务），后续可通过 vLLM/TensorRT-LLM 实现批处理。

---

## 七、分阶段实施计划

### 阶段 1: 快速接入 (1-2 天)

**目标：先跑通能用的，验证可行性**

```
Day 1:
├── 克隆 SAM 3D Objects 仓库
├── 下载 ViT-L 权重（轻量先验证）
├── 在测试环境运行推理
├── 验证 .ply 输出能否在 Spark 渲染器正常显示
└── 测试单图→3D 完整流程

Day 2:
├── 克隆 SAM 3D Body 仓库
├── 下载 ViT-H 权重
├── 测试人体重建
├── 验证 .glb 骨骼模型能否在 Threepipe 渲染
└── 写可行性验证报告
```

### 阶段 2: 后端集成 (3-5 天)

```
Day 3-4: SAM 3D Objects 服务
├── 创建 sam3d_objects_service.py
├── 实现 generate_from_image() + check_status()
├── 添加 API 路由 /generate/sam3d-objects
├── 创建数据库表 sam3d_tasks
├── 实现进度回调（viewer:progress 消息）
└── 单元测试

Day 5-6: SAM 3D Body 服务
├── 创建 sam3d_body_service.py
├── 实现 generate_from_image() + 关键点提示
├── 添加 API 路由 /generate/sam3d-body
├── 集成测试
└── 错误处理 + 超时管理

Day 7: 联合模式 + 配置
├── 创建 sam3d_joint_service.py
├── 添加双厂商配置
├── 环境变量模板 .env.example 更新
└── Docker Compose 配置
```

### 阶段 3: 前端适配 (2-3 天)

```
Day 8-9:
├── 生成页面：添加 SAM 3D 引擎卡片
├── SAM 3D Objects 专属：掩码上传组件
├── SAM 3D Body 专属：关键点编辑器
├── 画廊：SAM 3D 模型徽章
├── 引擎选择器：新格式映射
└── 加载进度显示适配

Day 10:
├── 端到端测试
├── UI 优化
└── 用户体验打磨
```

### 阶段 4: 部署与优化 (2-3 天)

```
Day 11-12:
├── Docker 镜像构建（sam3d-objects, sam3d-body）
├── docker-compose-sam3d.yml
├── 模型权重管理脚本
├── 健康检查 + 监控集成（Prometheus metrics）
└── 启动/停止脚本

Day 13:
├── 性能优化（TorchScript/TensorRT）
├── 文档完善
├── 发布 notes
└── Gitee 提交
```

**总计：约 2 周（13 个工作日）**

---

## 八、测试策略

### 8.1 测试用例清单

```
□ TC-SAM-001: 单图→物体 .ply（自动分割模式）
□ TC-SAM-002: 单图+掩码→物体 .ply（手动掩码）
□ TC-SAM-003: 多物体场景重建（检测物体数≥2）
□ TC-SAM-004: 遮挡/杂乱背景物体重建
□ TC-SAM-005: 小物体重建（< 图片面积10%）
□ TC-SAM-006: 单图→人体 .glb
□ TC-SAM-007: 带关键点提示的人体重建
□ TC-SAM-008: 多人场景检测（取最大人体）
□ TC-SAM-009: 人+物联合重建
□ TC-SAM-010: 输出 .ply 在 Spark 渲染器验证
□ TC-SAM-011: 输出 .glb 在 Threepipe 渲染器验证
□ TC-SAM-012: 加载进度实时同步到前端
□ TC-SAM-013: 生成失败错误处理（超时/OOM）
□ TC-SAM-014: 并发生成队列管理
□ TC-SAM-015: 下载接口验证
□ TC-SAM-016: 画廊悬停加载适配
```

### 8.2 验收标准

| 指标 | 目标值 |
|------|--------|
| 单物体重建成功率 | ≥ 95% |
| 人体重建成功率 | ≥ 90% |
| .ply 渲染兼容性 | 100% (Spark/Aholo) |
| .glb 渲染兼容性 | 100% (Threepipe/PlayCanvas) |
| 超时处理 | 5分钟超时 + 友好错误提示 |
| 加载进度准确性 | 进度与viewer:progress消息一致 |
| API 响应时间 (状态查询) | < 50ms |

---

## 九、风险与缓解

| 风险 | 概率 | 影响 | 缓解措施 |
|------|------|------|---------|
| SAM License 商用限制 | 中 | 高 | 优先确认License条款，必要时联系Meta |
| 权重下载网络问题 | 高 | 中 | 国内镜像 + 离线备份 |
| 显存不足（开发机） | 高 | 中 | 先使用ViT-L(12GB) + HuggingFace API降级 |
| 推理速度慢影响体验 | 中 | 中 | 预生成缩略图 + 进度条 + 后台队列 |
| .ply 大尺寸加载慢 | 中 | 低 | 已有的流式压缩管线可直接复用 |
| PyTorch版本兼容 | 低 | 中 | 使用Docker封装，环境隔离 |
| 与现有引擎冲突 | 低 | 低 | 独立端口 + 独立容器 |

---

## 十、交付物清单

### 10.1 代码文件

```
backend/app/services/generation/
├── sam3d_objects_service.py       # SAM 3D Objects 完整服务
├── sam3d_body_service.py          # SAM 3D Body 完整服务
└── sam3d_joint_service.py         # 联合模式服务

backend/app/services/generation/__init__.py   # 更新：新增3个工厂函数

backend/app/api/v1/generation.py              # 更新：新增3个生成路由 + 状态/下载分支

backend/app/config.py                         # 更新：新增 SAM 3D 配置段

backend/alembic/versions/xxx_add_sam3d_tasks.py  # 数据库迁移

docker/
├── sam3d-objects/Dockerfile
├── sam3d-body/Dockerfile
└── docker-compose-sam3d.yml

scripts/
├── download-sam3d-models.sh        # 权重下载脚本（含国内镜像）
├── start-sam3d.sh                  # 启动脚本
└── test-sam3d-integration.sh       # 集成测试脚本

src/web-frontend/src/
├── pages/Gallery/GalleryPage.tsx   # 更新：SAM 3D 模型徽章
├── pages/Generation/               # 更新：新引擎卡片、掩码上传、关键点编辑器
└── showcase/utils/engineSelector.ts  # 更新：新格式映射
```

### 10.2 文档文件

```
docs/02-设计文档/SAM-3D集成方案设计-v1.0.md    # 本文档
docs/04-开发文档/SAM-3D快速启动指南-v1.0.md     # 快速启动指南
docs/04-开发文档/SAM-3D集成完成报告-v1.0.md     # 完成后验收报告
```

### 10.3 模型文件 (不提交Git)

```
models/
├── sam3d-objects/
│   └── sam3d_objects_vit_h.pth    # ~2.5GB
└── sam3d-body/
    └── sam3d_body_dinov3_h.pth    # ~1.8GB
```

---

## 十一、快速启动检查清单

实现时按以下顺序执行：

- [ ] 1. 克隆 SAM 3D Objects + Body 仓库并验证推理
- [ ] 2. 下载权重文件到 `models/` 目录
- [ ] 3. 创建 `sam3d_objects_service.py`（参考 `gamba_service.py` 模式）
- [ ] 4. 创建 `sam3d_body_service.py`
- [ ] 5. 更新 `generation.py` API 路由（3个新端点 + 状态/下载分支）
- [ ] 6. 更新 `__init__.py` 服务工厂函数
- [ ] 7. 更新 `config.py` 双厂商配置
- [ ] 8. 创建数据库迁移文件
- [ ] 9. 更新 `.env.example`
- [ ] 10. 前端引擎卡片 + 专属 UI 组件
- [ ] 11. Docker 镜像构建 + compose 配置
- [ ] 12. 集成测试 + 端到端验证
- [ ] 13. 文档完善 + Gitee 提交

---

> **下一步行动**: 确认 GPU 资源可用后，按阶段1开始快速接入验证。
