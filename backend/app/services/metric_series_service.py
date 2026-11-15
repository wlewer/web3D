"""
时序指标服务（metric_series）
==============================
看板趋势图的「历史数据」读写层（S1-7）。

设计要点
--------
- 写入：`append_metric`（单点）/ `append_points`（批量，供 WS 帧落库复用）。
- 读取：`query_series` 支持按 entity/metric/datasource + 时间窗过滤，**自带降采样**（防大区间拖垮前端）。
- 契约稳定：将来换 TimescaleDB 超表/连续聚合时只改本文件实现，调用方零改动。
"""
from __future__ import annotations

from datetime import datetime, timedelta, timezone
from typing import Any, Iterable, Optional

from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.metric_series import MetricSeries

DEFAULT_WINDOW_MINUTES = 60
DEFAULT_LIMIT = 2000
DEFAULT_MAX_POINTS = 240


def _utcnow() -> datetime:
    return datetime.now(timezone.utc)


def _as_utc(dt: datetime) -> datetime:
    """统一为 tz-aware UTC（SQLite 回读可能是 naive）。"""
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt


async def append_metric(
    db: AsyncSession,
    *,
    metric: str,
    value: float,
    entity_id: Optional[str] = None,
    datasource_id: Optional[str] = None,
    tenant_id: Optional[str] = None,
    ts: Optional[datetime] = None,
) -> MetricSeries:
    """写入单个指标点（不 commit，由调用方决定事务边界）。"""
    row = MetricSeries(
        tenant_id=tenant_id,
        datasource_id=datasource_id,
        entity_id=entity_id,
        metric=metric,
        value=float(value),
        ts=ts or _utcnow(),
    )
    db.add(row)
    return row


async def append_points(
    db: AsyncSession, points: Iterable[dict[str, Any]]
) -> int:
    """批量写入指标点并提交，返回写入条数。

    point 形如：{metric, value, entity_id?, datasource_id?, tenant_id?, ts?}
    """
    count = 0
    for p in points:
        metric = p.get("metric")
        value = p.get("value")
        if not metric or value is None:
            continue
        try:
            numeric = float(value)
        except (TypeError, ValueError):
            continue  # 非数值指标不入时序表
        await append_metric(
            db,
            metric=str(metric),
            value=numeric,
            entity_id=p.get("entity_id"),
            datasource_id=p.get("datasource_id"),
            tenant_id=p.get("tenant_id"),
            ts=p.get("ts"),
        )
        count += 1
    if count:
        await db.commit()
    return count


async def query_series(
    db: AsyncSession,
    *,
    entity_id: Optional[str] = None,
    metric: Optional[str] = None,
    datasource_id: Optional[str] = None,
    tenant_id: Optional[str] = None,
    since: Optional[datetime] = None,
    until: Optional[datetime] = None,
    limit: int = DEFAULT_LIMIT,
    max_points: int = DEFAULT_MAX_POINTS,
) -> list[dict]:
    """查询时序点（按时间升序，超出 max_points 自动降采样）。"""
    if since is None and until is None:
        since = _utcnow() - timedelta(minutes=DEFAULT_WINDOW_MINUTES)

    stmt = select(MetricSeries)
    if entity_id:
        stmt = stmt.where(MetricSeries.entity_id == entity_id)
    if metric:
        stmt = stmt.where(MetricSeries.metric == metric)
    if datasource_id:
        stmt = stmt.where(MetricSeries.datasource_id == datasource_id)
    if tenant_id:
        stmt = stmt.where(MetricSeries.tenant_id == tenant_id)
    if since:
        stmt = stmt.where(MetricSeries.ts >= since)
    if until:
        stmt = stmt.where(MetricSeries.ts <= until)

    stmt = stmt.order_by(MetricSeries.ts.asc()).limit(max(1, min(limit, DEFAULT_LIMIT)))
    res = await db.execute(stmt)
    rows = list(res.scalars().all())

    points = [
        {
            "metric": r.metric,
            "entity_id": r.entity_id,
            "value": r.value,
            "ts": _as_utc(r.ts).isoformat() if r.ts else None,
        }
        for r in rows
    ]
    return downsample(points, max_points)


def downsample(points: list[dict], max_points: int) -> list[dict]:
    """等步长降采样：点数超过 max_points 时按桶取均值（保留首尾趋势）。"""
    if max_points <= 0 or len(points) <= max_points:
        return points

    bucket_size = len(points) / max_points
    out: list[dict] = []
    for i in range(max_points):
        start = int(i * bucket_size)
        end = int((i + 1) * bucket_size)
        chunk = points[start:end] or [points[min(start, len(points) - 1)]]
        values = [c["value"] for c in chunk if isinstance(c.get("value"), (int, float))]
        if not values:
            continue
        out.append(
            {
                "metric": chunk[0].get("metric"),
                "entity_id": chunk[0].get("entity_id"),
                "value": sum(values) / len(values),
                "ts": chunk[-1].get("ts"),
            }
        )
    return out


def flatten_numeric(data: Any, prefix: str = "") -> dict[str, float]:
    """把帧数据展平为 {指标路径: 数值}（仅数值叶子）。

    例：{"env": {"temperature": 22.5}, "alarms": {"count": 3}}
      → {"env.temperature": 22.5, "alarms.count": 3}
    布尔值不算数值（避免 True→1 污染时序）。
    """
    out: dict[str, float] = {}
    if isinstance(data, dict):
        for k, v in data.items():
            key = f"{prefix}.{k}" if prefix else str(k)
            if isinstance(v, dict):
                out.update(flatten_numeric(v, key))
            elif isinstance(v, (int, float)) and not isinstance(v, bool):
                out[key] = float(v)
    return out


def points_from_frame(
    data: dict,
    *,
    entity_id: Optional[str] = None,
    datasource_id: Optional[str] = None,
    tenant_id: Optional[str] = None,
    ts: Optional[datetime] = None,
) -> list[dict]:
    """把一帧数据转成可落库的指标点列表（WS 帧自动入时序库用）。"""
    return [
        {
            "metric": path,
            "value": value,
            "entity_id": entity_id,
            "datasource_id": datasource_id,
            "tenant_id": tenant_id,
            "ts": ts or _utcnow(),
        }
        for path, value in flatten_numeric(data).items()
    ]


# ==================== 保留策略 / 清理（防表无限增长） ====================

async def purge_old_metrics(
    db: AsyncSession,
    *,
    retention_days: Optional[int] = None,
    tenant_id: Optional[str] = None,
    datasource_id: Optional[str] = None,
    allow_all: bool = False,
) -> int:
    """
    清理超过保留期的时序点，返回删除行数。

    - `retention_days` 缺省取 `settings.METRIC_SERIES_RETENTION_DAYS`（默认 30 天）
    - `tenant_id` / `datasource_id` 可选过滤（租户级 / 单数据源级清理）
    - **★ P0-A1 防线**：`tenant_id` 为空时**必须**显式传 `allow_all=True` 才允许全量清理。
      原先用「`tenant_id=None` 即不过滤」的语义重载，导致
      「非管理员但没有租户上下文」的调用会**删除全库所有租户**的时序点（不可逆）。
      调用方（API 层）须负责鉴权；本层做兜底拒绝。
    """
    days = retention_days
    if days is None:
        try:
            from app.config import settings

            days = int(getattr(settings, "METRIC_SERIES_RETENTION_DAYS", 30) or 30)
        except Exception:  # noqa: BLE001 — 配置读取失败按默认 30 天
            days = 30
    days = max(1, int(days))
    cutoff = _utcnow() - timedelta(days=days)

    stmt = delete(MetricSeries).where(MetricSeries.ts < cutoff)
    if tenant_id:
        stmt = stmt.where(MetricSeries.tenant_id == tenant_id)
    elif not allow_all:
        # ★ P0-A1 兜底防线：既无租户、又未显式授权全量 → 拒绝执行（宁可报错也不误删全库）
        raise ValueError("purge_old_metrics 需要 tenant_id，或显式传入 allow_all=True")
    if datasource_id:
        stmt = stmt.where(MetricSeries.datasource_id == datasource_id)

    result = await db.execute(stmt)
    await db.commit()
    return int(result.rowcount or 0)


async def purge_by_datasource(db: AsyncSession, datasource_id: str) -> int:
    """
    删除某数据源的全部时序点（数据源删除时级联调用，防孤儿数据）。

    ★ P1-3：**本函数不提交事务**——由调用方（`datasource_service.delete_datasource`）
    统一 commit，使「删时序点 + 删数据源」处于同一事务，避免前者成功、后者失败
    时留下不可回滚的不一致。
    """
    result = await db.execute(
        delete(MetricSeries).where(MetricSeries.datasource_id == datasource_id)
    )
    return int(result.rowcount or 0)
