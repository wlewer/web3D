"""
数据源 Schema（twin_datasources）
==================================
请求/响应契约。字段大小写：
  - 请求体 / 响应体均为 **snake_case**（后端契约）。
  - 前端经 `apiFetch`/fetch 消费（与后端一致）；若经 axios 拦截器则自动转 camel。
"""
from typing import Any, Literal, Optional

from pydantic import BaseModel, Field

# 支持的数据源类型（db/excel 为后续阶段，先声明以便前端下拉）
DatasourceType = Literal["rest", "ws", "db", "excel"]


class DatasourceCreate(BaseModel):
    """新建数据源（config 含密钥，落库前加密）"""

    name: str = Field(..., min_length=1, max_length=100, description="数据源名称")
    type: DatasourceType = Field(..., description="rest | ws | db | excel")
    config: dict[str, Any] = Field(
        default_factory=dict,
        description="连接配置（endpoint/headers/params/timeout…；含密钥亦在此，落库加密）",
    )
    refresh_interval: Optional[int] = Field(
        default=None, ge=1, le=86400, description="轮询秒数（ws 忽略）"
    )


class DatasourceUpdate(BaseModel):
    """更新数据源（未传字段保持不变；config 缺省=保留原配置）"""

    name: Optional[str] = Field(default=None, min_length=1, max_length=100)
    config: Optional[dict[str, Any]] = None
    refresh_interval: Optional[int] = Field(default=None, ge=1, le=86400)
    is_active: Optional[bool] = None


class DatasourceOut(BaseModel):
    """数据源响应（config 已脱敏，密钥字段打码）"""

    id: str
    name: str
    type: str
    config: dict[str, Any] = Field(default_factory=dict, description="脱敏后的连接配置")
    has_secret: bool = Field(default=False, description="是否含密钥字段（前端只显示「已配置」）")
    refresh_interval: Optional[int] = None
    is_active: bool = True
    created_at: Optional[str] = None
    updated_at: Optional[str] = None


class DatasourceTestResult(BaseModel):
    """连接测试结果（不抛异常，用 ok/error 表达）"""

    ok: bool
    type: str
    latency_ms: Optional[int] = None
    status_code: Optional[int] = None
    sample: Optional[str] = Field(default=None, description="响应样本（截断，便于排障）")
    error: Optional[str] = None
