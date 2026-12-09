"""功能闭环旧库迁移与部署种子的隔离文件数据库测试。"""

import pytest
from sqlalchemy import func, inspect, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.models.dev_knowledge import DevItem, DevProject, DevRelation, DevTag
from app.services.dev_knowledge_catalog import FEATURE_MANIFESTS
from database.migrations import seed_dev_knowledge_gaussian as history_seed
from database.migrations.add_dev_item_feature_key import INDEX_NAME, migrate
from database.migrations.seed_dev_knowledge_features import seed

# 预期 relation 数 = 功能清单全部资产数（每个资产落 1 条 relation；勿硬编码，挂载新资产自动适配）
EXPECTED_CATALOG_RELATIONS = sum(len(m.assets) for m in FEATURE_MANIFESTS.values())


@pytest.mark.asyncio
async def test_feature_key_migration_is_idempotent_and_unique(tmp_path):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'legacy.db').as_posix()}"
    engine = create_async_engine(url)
    async with engine.begin() as conn:
        await conn.execute(text("CREATE TABLE dev_items (number INTEGER PRIMARY KEY, id VARCHAR(36))"))
    await engine.dispose()

    first = await migrate(url)
    second = await migrate(url)
    assert first == {"column_added": True, "index_created": True}
    assert second == {"column_added": False, "index_created": False}

    engine = create_async_engine(url)
    async with engine.begin() as conn:
        columns = await conn.run_sync(lambda sync: inspect(sync).get_columns("dev_items"))
        indexes = await conn.run_sync(lambda sync: inspect(sync).get_indexes("dev_items"))
        assert "feature_key" in {column["name"] for column in columns}
        assert any(index["name"] == INDEX_NAME and index["unique"] for index in indexes)
        await conn.execute(text("INSERT INTO dev_items (id, feature_key) VALUES ('a', 'same'), ('b', NULL)"))
        with pytest.raises(IntegrityError):
            await conn.execute(text("INSERT INTO dev_items (id, feature_key) VALUES ('c', 'same')"))
    await engine.dispose()


@pytest.mark.asyncio
async def test_feature_seed_creates_catalog_once_without_duplicates(tmp_path):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'seed.db').as_posix()}"
    first = await seed(url)
    second = await seed(url)
    assert first["created"] == 2
    assert first["relations_added"] == EXPECTED_CATALOG_RELATIONS  # 动态推导，勿硬编码（挂载新资产自动适配）
    assert all(row["assets_linked"] for row in first["features"])
    assert second["created"] == 0
    assert second["updated"] == 0
    assert second["relations_added"] == 0
    assert second["unchanged"] == 2

    engine = create_async_engine(url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with sessions() as db:
        assert (await db.execute(select(func.count(DevProject.id)))).scalar_one() == 1
        assert (await db.execute(select(func.count(DevTag.id)))).scalar_one() == 5
        assert (await db.execute(select(func.count(DevItem.id)))).scalar_one() == 2
        assert (await db.execute(select(func.count(DevRelation.id)))).scalar_one() == EXPECTED_CATALOG_RELATIONS
        rows = (await db.execute(select(DevItem).where(DevItem.feature_key.is_not(None)))).scalars().all()
        assert {row.feature_key for row in rows} == {"orbit-capture", "gaussian-generation"}
        assert all(row.stage == "scope" for row in rows)
    await engine.dispose()


@pytest.mark.asyncio
async def test_fresh_feature_then_history_seed_closes_orbit_once(tmp_path, monkeypatch):
    url = f"sqlite+aiosqlite:///{(tmp_path / 'fresh-closure.db').as_posix()}"
    features = await seed(url)
    assert features["created"] == 2
    assert features["relations_added"] == EXPECTED_CATALOG_RELATIONS

    monkeypatch.setattr(history_seed.settings, "DATABASE_URL", url)
    first = await history_seed.seed()
    second = await history_seed.seed()
    assert first["records"] == 44
    assert first["feature_closure_updated"] is True
    assert second["created"] == 0
    assert second["updated"] == 0
    assert second["feature_closure_updated"] is False

    engine = create_async_engine(url)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    async with sessions() as db:
        orbit = (await db.execute(
            select(DevItem).where(DevItem.feature_key == "orbit-capture")
        )).scalar_one()
        assert orbit.stage == "verify"
        assert orbit.decision
        assert (await db.execute(text("PRAGMA integrity_check"))).scalar_one() == "ok"
    await engine.dispose()
