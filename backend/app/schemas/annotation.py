"""
空间标注 Pydantic 契约（2026-08-23）

GET 返回 { success, total, data:[标注对象] }，与前端 useModelAnnotations 期望一致。
PUT 接收整集标注数组（前端编辑器整集保存），后端单事务 upsert + 软删缺失项。
"""
from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class AnnotationResponse(BaseModel):
    success: bool = True
    total: int = 0
    data: List[Dict[str, Any]] = Field(default_factory=list)
    # ★ P0-7 乐观锁：返回模型 updated_at 基线（ISO8601），客户端下次保存原样回传以检测并发冲突
    version: Optional[str] = None


# PUT 整集：接收前端 ModelAnnotation 对象数组（宽松，允许前端任意扩展字段）
class AnnotationBulkUpdate(BaseModel):
    items: List[Dict[str, Any]] = Field(default_factory=list)
    # ★ P0-7 乐观锁：客户端加载时看到的模型 updated_at 基线。
    # 传入且与服务端不一致（他人已保存）→ 409 冲突；缺省 = 强制覆盖（向后兼容老客户端）。
    version: Optional[str] = Field(
        default=None,
        description="乐观锁基线：传入客户端加载时看到的模型 updated_at，服务端已更新则返回 409",
    )
