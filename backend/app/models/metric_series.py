"""
时序指标表（metric_series）
============================
看板趋势图的「历史数据」真源（S1-7）。

背景：WS/REST 只推**实时帧**，而趋势图/同比/环比需要**历史序列**——
不落库则趋势图永远只有当下一个点（方案 §9.2-G2）。

★ 存储策略（P0 最小改造，零新依赖）：
  - 先用现有数据库（dev=SQLite / prod=PostgreSQL）普通表 + 复合索引 (entity_id, metric, ts)。
  - 数据量增大后可选 TimescaleDB 超表/连续聚合（方案 §2.5-E），届时只换 service 实现，契约不变。
  - 写入统一走 `services/metric_series_service.append_metric()`；
    读取走 `query_series()`（自带降采样上限，防大区间拖垮前端）。
"""
from __future__ import annotations

from datetime import datetime, timezone

from sqlalchemy import Column, DateTime, Float, Index, Integer, String

from app.database import Base


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


class MetricSeries(Base):
    """时序指标点（metric_series）"""

    __tablename__ = "metric_series"

    id = Column(Integer, primary_key=True, autoincrement=True)
    tenant_id = Column(String(36), nullable=True, index=True)
    datasource_id = Column(
        String(36), nullable=True, index=True, comment="来源数据源（可空=直报）"
    )
    entity_id = Column(String(64), nullable=True, index=True, comment="孪生实体 ID")
    metric = Column(String(64), nullable=False, index=True, comment="指标名，如 temperature")
    value = Column(Float, nullable=False, comment="指标值")
    ts = Column(DateTime(timezone=True), nullable=False, index=True, comment="采样时间")
    created_at = Column(DateTime, default=_utcnow)

    __table_args__ = (
        Index("ix_metric_series_lookup", "entity_id", "metric", "ts"),
    )

    def to_dict(self) -> dict:
        return {
            "entity_id": self.entity_id,
            "metric": self.metric,
            "value": self.value,
            "ts": self.ts.isoformat() if self.ts else None,
        }

    def __repr__(self) -> str:
        return f"<MetricSeries {self.entity_id}.{self.metric}={self.value}@{self.ts}>"
