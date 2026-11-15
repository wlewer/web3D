"""
展厅场景编排 Pydantic 契约（2026-09-11）

★ 字段大小写铁律（见 .codebuddy/rules/engine-field-naming.mdc + axios 拦截器实测）
  后端**直接输出 camelCase**。原因：前端 `axiosInstance` 的 transformKeys 是
  「递归 + 双写（原 key 与 camel key 同时保留）」策略——
    · 后端给 camel → 转换器幂等，单写，响应体积不膨胀；
    · 后端给 snake → 每个字段生成两个 key，响应体积约翻倍。
  而前端 `types.ts` 的 SceneDocument/SceneInstance 全 camel，故直接 camel 输出是
  唯一既正确又省流量的选择。DB 列名保持 snake（键列），互不冲突。

★ 宽松载荷原则（沿用 model_annotations 的成熟做法）
  SceneInstance / SceneInfo 是**前端权威对象**，后端不重复声明其 40+ 字段——
  声明即「同物异名」风险源。后端只用键列做索引/排序/统计，`data` JSON 原样存取。
"""
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


# ==========================================================================
# 输出：列表摘要（左栏场景切换卡片用，字段稳定）
# ==========================================================================
class SceneSummary(BaseModel):
    id: str
    name: str
    slug: Optional[str] = None
    status: str = "draft"
    version: int = 1
    coverUrl: Optional[str] = None
    roomModelId: Optional[str] = None
    instanceCount: int = 0
    hotspotCount: int = 0
    updatedAt: Optional[str] = None
    createdAt: Optional[str] = None


class SceneListResponse(BaseModel):
    success: bool = True
    total: int = 0
    data: List[SceneSummary] = Field(default_factory=list)


class ScenePublicListResponse(BaseModel):
    """前台「空间展厅」入口的公开卡片列表（匿名可读，只含已发布场景）"""
    success: bool = True
    total: int = 0
    data: List[Dict[str, Any]] = Field(default_factory=list)


# ==========================================================================
# 输入：整集保存（权威载荷 = SceneDocument）
# ==========================================================================
class SceneSave(BaseModel):
    """整集保存。带 `version` 走 CAS（冲突 409）；不带则强制覆盖（向后兼容）。"""
    name: Optional[str] = None
    slug: Optional[str] = None
    status: Optional[str] = None
    version: Optional[int] = Field(
        default=None,
        description="乐观锁基线：客户端加载时看到的場景 version，服务端已变更则 409",
    )
    room: Optional[Dict[str, Any]] = None
    instances: List[Dict[str, Any]] = Field(default_factory=list)
    cruise: Optional[Dict[str, Any]] = None
    # 数据面板（ScenePanel[]，场景级；只存绑定引用）。None=未传保持原值（与 room 三态同范式）
    panels: Optional[List[Dict[str, Any]]] = None
    coverUrl: Optional[str] = None
    data: Optional[Dict[str, Any]] = None
    # ★ 看板距离剔除阈值（米）——落库位置是 `scenes.data.panel.cullM`（零迁移），
    #   但**接口契约保持顶层**，与前端 SceneDocument.panelCullM 同名同语义。
    #   历史案：这个键此前既不在载荷里、也没有对应列，导致编辑器设的值永远进不了清单。
    panelCullM: Optional[float] = Field(
        default=None,
        description="看板距离剔除阈值（米；0=不剔除）。None=未传，保持原值",
    )


class SceneCreate(BaseModel):
    name: Optional[str] = Field(default="未命名展厅")
    slug: Optional[str] = None
    room: Optional[Dict[str, Any]] = None
    cruise: Optional[Dict[str, Any]] = None


# ==========================================================================
# 输出：单场景文档 / manifest
# ==========================================================================
class SceneDocumentResponse(BaseModel):
    success: bool = True
    data: Optional[Dict[str, Any]] = None
    version: Optional[int] = None


class SceneManifestResponse(BaseModel):
    """前台只读消费的清单（published_manifest 快照，或实时派生）"""
    success: bool = True
    sceneId: Optional[str] = None
    name: Optional[str] = None
    status: Optional[str] = None
    publishedAt: Optional[str] = None
    version: Optional[int] = None
    data: Optional[Dict[str, Any]] = None


class ScenePublishResponse(BaseModel):
    success: bool = True
    message: str = ""
    version: Optional[int] = None
    hotspotCount: int = 0
    instanceCount: int = 0
    # 匿名取帧令牌（数据源处理设计 v1.0 §5.2）：每次发布轮换，发布者随展厅链接（?pt=）分发
    publishToken: Optional[str] = None
    warnings: List[str] = Field(default_factory=list)
