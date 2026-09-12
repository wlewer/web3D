"""
Web3D Backend - 数字孪生看板 Schema
Digital twin dashboard request/response schemas

Phase 2：园区 3DGS 数字孪生看板数据源（后端指标契约）。
字段结构与前端 AnnotationBinding.fields 的 JSON 路径一一对应：
  env.temperature / env.humidity / alarms.count / stock.count / power.kwh
前端 resolveJsonPath 直接按这些路径取值，无额外映射。
"""
from typing import Any, Optional

from pydantic import BaseModel, Field


class EnvMetrics(BaseModel):
    """环境指标"""
    temperature: float  # ℃
    humidity: float     # %


class AlarmMetrics(BaseModel):
    """告警指标"""
    count: int


class StockMetrics(BaseModel):
    """库存指标"""
    count: int


class PowerMetrics(BaseModel):
    """能耗指标"""
    kwh: float


class BuildingMetrics(BaseModel):
    """
    单栋建筑的数字孪生指标。

    GET /api/v1/dashboard/park/{park_id}/buildings/{building_id} 响应体。
    updated_at 为 ISO8601，供前端 HUD 展示「更新于」。
    """
    park_id: str
    building_id: str
    updated_at: str  # ISO8601（如 2026-08-23T10:20:00Z）
    env: EnvMetrics
    alarms: AlarmMetrics
    stock: StockMetrics
    power: PowerMetrics


class DashboardFrame(BaseModel):
    """
    统一数据帧（S1-2）。

    `GET /api/v1/dashboard/frames` 与 `WS /api/v1/dashboard/ws` 推送**共用此形状**，
    保证「拉取」与「推送」两路语义一致，前端 BindingRow 解析零差异。

    - data：按 `{槽位: JSON路径}` 映射后的业务键值（前端直接消费）
    - raw：原始响应（排障用，可选）
    - fallback=True 表示取数失败/无数据源，已回退演示数据（前端应显「演示数据」角标）
    """

    datasource_id: Optional[str] = None
    datasource_name: Optional[str] = None
    datasource_type: Optional[str] = None
    entity_id: Optional[str] = None
    updated_at: str
    data: dict[str, Any] = Field(default_factory=dict)
    raw: dict[str, Any] = Field(default_factory=dict)
    fallback: bool = False
    error: Optional[str] = None
