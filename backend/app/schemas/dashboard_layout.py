"""
看板布局 Schema（dashboard_layouts）
=====================================
请求/响应契约。字段大小写：
  - 请求体 / 响应体均为 **snake_case**（后端契约）。
  - 前端经 `axiosInstance` 消费（响应拦截器自动转 camelCase；请求体仍写 snake）。
"""
from typing import Any, Optional

from pydantic import BaseModel, Field

# 单布局区块数上限（防超大 payload 拖库/拖渲染）
MAX_BLOCKS = 500
# blocks_json 序列化后的大致体积上限（字符数）
MAX_BLOCKS_JSON_CHARS = 2_000_000


class DashboardLayoutSave(BaseModel):
    """保存/更新布局（PUT 为 upsert）"""

    name: Optional[str] = Field(default=None, max_length=100, description="布局名称（可选）")
    blocks: list[dict[str, Any]] = Field(
        default_factory=list,
        max_length=MAX_BLOCKS,
        description="区块数组（绝对定位版式树；与前端 saveDashboardEdits 同形状）",
    )
    version: Optional[int] = Field(
        default=None,
        ge=1,
        description="乐观锁：传入当前版本则以 CAS 更新，冲突返回 409；缺省=强制覆盖",
    )


class DashboardLayoutOut(BaseModel):
    """布局响应"""

    id: str
    template_id: str
    name: Optional[str] = None
    blocks: list[dict[str, Any]] = Field(default_factory=list)
    version: int
    created_at: Optional[str] = None
    updated_at: Optional[str] = None
