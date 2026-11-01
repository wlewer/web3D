"""
Web3D Backend - 3D模型Schema
3D Model request/response schemas
"""
from pydantic import BaseModel, Field, model_validator
from typing import Optional, List, Dict, Any
from datetime import datetime
from enum import Enum


class ModelCategory(str, Enum):
    """模型分类枚举"""
    CHARACTER = "character"
    SCENE = "scene"
    PROP = "prop"
    VEHICLE = "vehicle"
    BOX = "box"
    ANIMATION = "animation"
    NATURE = "nature"
    ANIMAL = "animal"
    ARCHITECTURE = "architecture"
    FOOD = "food"
    INDUSTRY = "industry"
    ART = "art"
    OTHER = "other"


class ModelStatus(str, Enum):
    """模型状态枚举"""
    PENDING = "pending"
    APPROVED = "approved"
    REJECTED = "rejected"
    ARCHIVED = "archived"
    DISABLED = "disabled"


class ModelFormat(str, Enum):
    """模型格式枚举"""
    GLB = "glb"
    GLTF = "gltf"
    FBX = "fbx"
    OBJ = "obj"
    PLY = "ply"
    SPLAT = "splat"
    STL = "stl"
    SPZ = "spz"
    SOG = "sog"
    COMPRESSED_PLY = "compressed.ply"
    STREAMING = "streaming"


class ModelBase(BaseModel):
    """模型基础Schema"""
    name: str = Field(..., min_length=1, max_length=255)
    description: Optional[str] = None
    category: ModelCategory = ModelCategory.OTHER
    format: ModelFormat
    model_url: str
    thumbnail_url: Optional[str] = None
    tags: Optional[List[str]] = None
    metadata_json: Optional[Dict[str, Any]] = None
    # 首页展示字段
    display_name: Optional[str] = None
    icon: Optional[str] = None
    color_hex: Optional[str] = None
    show_on_homepage: bool = False
    homepage_added: bool = False  # 是否已加入首页配置
    show_in_gallery: bool = False
    show_in_mobile: Optional[bool] = False  # ★ 是否同步到手机端 App（None 安全：兼容旧数据未回填）
    mobile_visible: Optional[bool] = True  # ★ 手机端 App 是否可见（L2 显示，与 show_in_mobile 解耦）
    sort_order: int = 0
    model_url_fallback: Optional[str] = None
    stream_url: Optional[str] = None  # 流式渲染URL
    camera_params: Optional[str] = None  # 保存的相机参数JSON


class ModelCreate(ModelBase):
    """创建模型Schema"""
    file_size: int = Field(..., gt=0)
    polygon_count: Optional[int] = None
    texture_count: Optional[int] = None
    stream_url: Optional[str] = None


class ModelUpdate(BaseModel):
    """更新模型Schema"""
    name: Optional[str] = Field(None, min_length=1, max_length=255)
    description: Optional[str] = None
    category: Optional[ModelCategory] = None
    thumbnail_url: Optional[str] = None
    tags: Optional[List[str]] = None
    metadata_json: Optional[Dict[str, Any]] = None
    polygon_count: Optional[int] = None
    texture_count: Optional[int] = None
    # 首页展示字段
    display_name: Optional[str] = None
    icon: Optional[str] = None
    color_hex: Optional[str] = None
    show_on_homepage: Optional[bool] = None
    homepage_added: Optional[bool] = None
    show_in_gallery: Optional[bool] = None
    show_in_mobile: Optional[bool] = None  # ★ 是否同步到手机端 App
    mobile_visible: Optional[bool] = None  # ★ 手机端 App 是否可见
    sort_order: Optional[int] = None
    model_url_fallback: Optional[str] = None
    stream_url: Optional[str] = None
    camera_params: Optional[str] = None


class ModelReviewRequest(BaseModel):
    """模型审核请求Schema"""
    status: ModelStatus
    rejection_reason: Optional[str] = None


class ModelResponse(ModelBase):
    """模型响应Schema"""
    id: str
    status: ModelStatus
    file_size: int
    polygon_count: Optional[int] = None
    texture_count: Optional[int] = None
    created_by: str
    reviewed_by: Optional[str] = None
    reviewed_at: Optional[datetime] = None
    rejection_reason: Optional[str] = None
    created_at: datetime
    updated_at: datetime
    # 社交统计
    likes_count: int = 0
    views_count: int = 0
    # 首页展示字段（响应中返回）
    display_name: Optional[str] = None
    icon: Optional[str] = None
    color_hex: Optional[str] = None
    show_on_homepage: bool = False
    homepage_added: bool = False  # 是否已加入首页配置
    show_in_gallery: bool = False
    show_in_mobile: Optional[bool] = False  # ★ 是否同步到手机端 App（None 安全：兼容旧数据未回填）
    mobile_visible: Optional[bool] = True  # ★ 手机端 App 是否可见（L2 显示，与 show_in_mobile 解耦）
    sort_order: int = 0
    model_url_fallback: Optional[str] = None

    has_streaming: bool = False  # 磁盘上是否有 meta.json + .webp 流式渲染文件
    has_lod: bool = False         # 是否有 lod-meta.json 渐进式 LOD 格式文件
    # ★ LOD 包总字节（lod-meta.json + 其声明的分块）。与 file_size（源包体积）是两个口径：
    #   走 LOD 通道时客户端下载的是这个包，不是源包。缺省 None = 未取到（前端回退显示源体积）。
    lod_size_bytes: Optional[int] = None
    # ★ 2026-10-29 行走模式：与模型同目录的碰撞体 URL（scene.voxel.json / scene.collision.glb）。
    #   引擎侧要求「有碰撞体 + 场景水平 ≥5m」才放开 walk；无碰撞体时该字段为 null，
    #   前端不传 ?collision= ⇒ 引擎 walkAllowed=false ⇒ 行走按钮不渲染。
    collision_url: Optional[str] = None
    has_collision: bool = False   # 是否带碰撞体（= collision_url 非空，供列表徽标/调试用）
    # ★ 2026-10-29：碰撞体候选信息（上传时探针结果，缓存在 metadata_json.collision）
    #   {eligible, reason, horizontal:[x,z], size:[x,y,z], suggest_fill, probed_at, ...}
    #   eligible=false 且 reason=horizontal_too_small 时，列表显示「不适用 · 水平 <5m」
    collision_meta: Optional[dict] = None
    # 碰撞体生成任务状态（ConvertTask.target_format='collision' 聚合，供列表显示生成中/排队中/失败）
    collision_task: Optional[dict] = None
    stream_format: Optional[str] = None  # ★ 具体流式/LOD 格式：'lod-sog'(octree 分级流式) 等；前端据此走 octree 渲染通道
    # ★ 2026-10-18：LOD 转换任务状态（convert_tasks.model_id 聚合，单一真源）
    #   {task_id, status, progress, message}；status ∈ running/queued/partial/paused/failed。
    #   列表「流式渲染」列据此展示「转换中 xx% / 转换失败」，覆盖上传自动/行内/批量三条路径。
    lod_task: Optional[dict] = None

    class Config:
        from_attributes = True

    @staticmethod
    def _fix_model_url(url: str) -> str:
        """将本地绝对路径转为 /static-models/ URL 路径。

        ★ 额外兜底：把 Windows 反斜杠统一为正斜杠。
          后端部分逻辑用 os.path.join 拼接相对路径后直接入库，Windows 上会产出
          /static-models/supersplat\\<id>\\meta.json 这类 URL，而 HTTP 路径只认
          正斜杠，会导致模型 404（且此类脏数据不会被其他分支修复）。
          对站点内 URL 仅替换分隔符，不影响缩略图查询串（如 ?t=xxx）。
        """
        if not url or url.startswith('http'):
            return url
        if url.startswith('/'):
            return url.replace('\\', '/')
        from pathlib import Path
        try:
            url_path = Path(url).resolve()
            parts = url_path.parts
            models_idx = parts.index('models')
            url_parts = parts[models_idx + 1:]
            return '/static-models/' + '/'.join(url_parts).replace('\\', '/')
        except (ValueError, IndexError):
            return url

    @model_validator(mode='before')
    @classmethod
    def convert_paths(cls, data):
        """自动修复 model_url 路径（支持 ORM 对象和 dict 两种输入），
        并对枚举字段做容错，避免单条脏数据导致整个列表接口 500。"""
        # 枚举合法值集合
        valid_formats = {f.value for f in ModelFormat}
        valid_categories = {c.value for c in ModelCategory}
        valid_status = {s.value for s in ModelStatus}

        def _safe_enum(value, valid_set, default):
            """非法枚举值降级为默认值，避免 pydantic ValidationError"""
            if value in valid_set:
                return value
            return default

        if isinstance(data, dict):
            if 'model_url' in data:
                data['model_url'] = cls._fix_model_url(data['model_url'])
            # 枚举容错（dict 输入）
            if 'format' in data:
                data['format'] = _safe_enum(data['format'], valid_formats, 'glb')
            if 'category' in data:
                data['category'] = _safe_enum(data['category'], valid_categories, 'other')
            if 'status' in data:
                data['status'] = _safe_enum(data['status'], valid_status, 'pending')
        else:
            # ORM 对象 → 直接修改属性
            url = getattr(data, 'model_url', '')
            fixed = cls._fix_model_url(url)
            if fixed != url:
                data.model_url = fixed
            # 枚举容错（ORM 输入）
            for field, valid_set, default in (
                ('format', valid_formats, 'glb'),
                ('category', valid_categories, 'other'),
                ('status', valid_status, 'pending'),
            ):
                cur = getattr(data, field, None)
                if cur is not None and cur not in valid_set:
                    setattr(data, field, default)
        # ★ 流式子格式派生（2026-10-10）：Model3D 无独立 stream_format 列，
        #   其值存在 metadata_json.stream_format；在此派生后 from_attributes 即可回填，
        #   供前端在模型列表明确标识 LOD / SOG 等流式类型，避免混淆「哪个流式模型」。
        meta = getattr(data, 'metadata_json', None)
        if isinstance(meta, dict):
            sf = meta.get('stream_format')
            if not sf and getattr(data, 'format', None) == 'streaming':
                sf = 'sog-bundle'  # 旧式 meta.json 打包 SOG 默认归类
            if sf:
                data.stream_format = sf
                if sf == 'lod-sog':
                    data.has_lod = True
        return data


class ModelListResponse(BaseModel):
    """模型列表响应Schema"""
    data: List[ModelResponse]
    total: int
    page: int
    page_size: int
    total_pages: int


class BatchReviewRequest(BaseModel):
    """批量审核请求Schema"""
    ids: List[str]
    status: ModelStatus
    rejection_reason: Optional[str] = None
