"""
时序指标 + 实时中枢测试（S1-7 / S1-3 底座）
============================================
验证要点：
- 帧数据展平：仅数值叶子入时序库（bool/字符串跳过）
- append_points + query_series 端到端（写入即查出）
- downsample 把点数压到上限
- WS 中枢：publish 投递 + latest 缓存 + 退订；队列满时丢旧保新
"""
import os
import sys
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest_asyncio
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker

from app.database import Base
from app.models.metric_series import MetricSeries  # noqa: F401 — 确保建表
from app.services import metric_series_service as ms
from app.services.ws_hub import DashboardWSHub

TEST_URL = "sqlite+aiosqlite:///:memory:"


@pytest_asyncio.fixture
async def db():
    engine = create_async_engine(TEST_URL, echo=False)
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    async with maker() as session:
        yield session
    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.drop_all)
    await engine.dispose()


# ==================== 展平 / 落库 ====================

def test_flatten_numeric_skips_bool_and_text():
    out = ms.flatten_numeric({"a": 1, "b": True, "c": "x", "d": {"e": 2.5}, "f": None})
    assert out == {"a": 1.0, "d.e": 2.5}


def test_points_from_frame_shape():
    pts = ms.points_from_frame(
        {"env": {"temperature": 21.5}, "alarms": {"count": 3}},
        entity_id="e1",
        datasource_id="ds1",
    )
    metrics = sorted(p["metric"] for p in pts)
    assert metrics == ["alarms.count", "env.temperature"]
    assert all(p["entity_id"] == "e1" and p["datasource_id"] == "ds1" for p in pts)
    assert all(p["ts"] is not None for p in pts)


async def test_append_then_query(db):
    written = await ms.append_points(
        db,
        ms.points_from_frame({"env": {"temperature": 21.5, "humidity": 50}, "alarms": {"count": 3}}, entity_id="e1"),
    )
    assert written == 3

    points = await ms.query_series(db, entity_id="e1")
    assert len(points) == 3
    assert {p["metric"] for p in points} == {"env.temperature", "env.humidity", "alarms.count"}
    assert all(p["ts"] for p in points)


async def test_query_filters_by_metric(db):
    await ms.append_points(
        db,
        [
            {"metric": "temperature", "value": 20.0, "entity_id": "e1"},
            {"metric": "humidity", "value": 55.0, "entity_id": "e1"},
        ],
    )
    only_temp = await ms.query_series(db, entity_id="e1", metric="temperature")
    assert len(only_temp) == 1
    assert only_temp[0]["value"] == 20.0


async def test_query_window_excludes_old_points(db):
    old_ts = datetime(2020, 1, 1, tzinfo=timezone.utc)
    await ms.append_points(db, [{"metric": "m", "value": 1.0, "entity_id": "e1", "ts": old_ts}])
    # 默认时间窗 = 最近 60 分钟 → 2020 年的点查不到
    assert await ms.query_series(db, entity_id="e1") == []


def test_downsample_reduces_points():
    points = [{"metric": "m", "entity_id": None, "value": float(i), "ts": None} for i in range(1000)]
    out = ms.downsample(points, 100)
    assert len(out) == 100
    # 不超过上限时原样返回
    assert ms.downsample(points[:5], 100) == points[:5]


# ==================== WS 中枢 ====================

def test_ws_hub_publish_latest_and_unsubscribe():
    hub = DashboardWSHub()
    import asyncio

    queue: asyncio.Queue = asyncio.Queue(maxsize=4)
    hub.subscribe("ds1", queue)

    delivered = hub.publish("ds1", {"v": 1})
    assert delivered == 1
    assert hub.get_latest("ds1") == {"v": 1}
    assert queue.get_nowait() == {"v": 1}

    hub.unsubscribe("ds1", queue)
    assert hub.subscriber_count("ds1") == 0
    # 退订后 publish 不再投递，但 latest 仍更新（供 /frames 拉取兜底）
    assert hub.publish("ds1", {"v": 2}) == 0
    assert hub.get_latest("ds1") == {"v": 2}


def test_ws_hub_drops_oldest_when_queue_full():
    hub = DashboardWSHub()
    import asyncio

    queue: asyncio.Queue = asyncio.Queue(maxsize=1)
    hub.subscribe("d", queue)
    hub.publish("d", {"v": 1})
    hub.publish("d", {"v": 2})  # 队列满 → 丢旧保新
    assert queue.get_nowait() == {"v": 2}


def test_ws_hub_stats():
    hub = DashboardWSHub()
    import asyncio

    hub.subscribe("a", asyncio.Queue())
    hub.subscribe("a", asyncio.Queue())
    hub.publish("a", {"v": 1})
    assert hub.subscriber_count() == 2
    stats = hub.stats()
    assert stats["subscribers"] == 2
    assert stats["cached_frames"] == 1


# ==================== 保留策略 / 级联清理 ====================

async def test_purge_old_metrics(db):
    """按保留期清理：超期点被删，新点保留。"""
    old = datetime(2020, 1, 1, tzinfo=timezone.utc)
    fresh = datetime.now(timezone.utc)
    await ms.append_points(
        db,
        [
            {"metric": "m", "value": 1.0, "entity_id": "e1", "ts": old},
            {"metric": "m", "value": 2.0, "entity_id": "e1", "ts": fresh},
        ],
    )

    # ★ P0-A1：无租户时必须显式授权全量，否则拒绝执行（原行为是"不过滤=全删"）
    deleted = await ms.purge_old_metrics(db, retention_days=30, allow_all=True)
    assert deleted == 1

    remaining = await ms.query_series(db, entity_id="e1")
    assert len(remaining) == 1
    assert remaining[0]["value"] == 2.0


async def test_purge_old_metrics_requires_scope(db):
    """★ P0-A1 回归：既无 tenant_id 又未 allow_all → 必须报错，绝不静默全删。"""
    old = datetime(2020, 1, 1, tzinfo=timezone.utc)
    await ms.append_points(db, [{"metric": "m", "value": 1.0, "entity_id": "e1", "ts": old}])

    raised = False
    try:
        await ms.purge_old_metrics(db, retention_days=30)
    except ValueError:
        raised = True
    assert raised, "无租户且未显式授权全量时必须拒绝执行"

    # 数据必须完好（注意：query_series 有默认时间窗，2020 年的点查不到 → 直接计数）
    from sqlalchemy import select

    rows = (await db.execute(select(MetricSeries))).scalars().all()
    assert len(rows) == 1, "拒绝执行后数据必须完好"


async def test_purge_old_metrics_tenant_scoped(db):
    """★ 租户级清理只影响本租户。"""
    old = datetime(2020, 1, 1, tzinfo=timezone.utc)
    db.add_all([
        MetricSeries(tenant_id="t1", entity_id="e1", metric="m", value=1.0, ts=old),
        MetricSeries(tenant_id="t2", entity_id="e2", metric="m", value=2.0, ts=old),
    ])
    await db.commit()

    deleted = await ms.purge_old_metrics(db, retention_days=30, tenant_id="t1")
    assert deleted == 1

    from sqlalchemy import select

    rows = (await db.execute(select(MetricSeries))).scalars().all()
    assert [r.tenant_id for r in rows] == ["t2"], "只应保留 t2（不得越权删其他租户）"


async def test_purge_by_datasource(db):
    """按数据源级联清理（数据源删除时调用，防孤儿数据）。"""
    await ms.append_points(
        db,
        [
            {"metric": "m", "value": 1.0, "datasource_id": "ds-1"},
            {"metric": "m", "value": 2.0, "datasource_id": "ds-2"},
        ],
    )
    deleted = await ms.purge_by_datasource(db, "ds-1")
    assert deleted == 1

    assert await ms.query_series(db, datasource_id="ds-1") == []
    assert len(await ms.query_series(db, datasource_id="ds-2")) == 1


# ==================== hub 缓存治理（TTL / LRU 回归保护） ====================

def test_ws_hub_latest_expires_by_ttl(monkeypatch):
    """超过 LATEST_TTL_SECONDS 未更新的帧视为过期（返回 None → 上层回退演示数据）。"""
    import time as _time
    from types import SimpleNamespace

    from app.services import ws_hub as mod

    hub = mod.DashboardWSHub()
    hub.publish("d", {"v": 1})
    assert hub.get_latest("d") == {"v": 1}

    frozen = _time.monotonic() + mod.LATEST_TTL_SECONDS + 1
    monkeypatch.setattr(mod, "time", SimpleNamespace(monotonic=lambda: frozen))

    assert hub.get_latest("d") is None
    assert hub.stats()["cached_frames"] == 0  # 过期即被清出


def test_ws_hub_latest_evicts_over_capacity():
    """缓存条目数超过 MAX_LATEST_ENTRIES 时按最久未更新淘汰（LRU），最新帧保留。"""
    from app.services import ws_hub as mod

    hub = mod.DashboardWSHub()
    total = mod.MAX_LATEST_ENTRIES + 20
    for i in range(total):
        hub.publish(f"d{i}", {"v": i})

    assert hub.stats()["cached_frames"] <= mod.MAX_LATEST_ENTRIES
    assert hub.get_latest(f"d{total - 1}") == {"v": total - 1}
    assert hub.get_latest("d0") is None  # 最旧已被淘汰
