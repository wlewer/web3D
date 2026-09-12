"""
看板布局持久化测试（S4-1）
============================
覆盖：
- 首次保存（upsert 新建，version=1）、再读回区块内容一致（往返无损）
- 乐观锁：带正确 version 更新成功且 version 递增；带过期 version → 409
- 不带 version = 强制覆盖（version 仍递增）
- 归属隔离：他人不可见（列表为空 / 详情 404），且不能覆盖他人布局
- 删除 204 后再取 404
- 鉴权：未登录 401
"""
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest_asyncio
from httpx import AsyncClient, ASGITransport
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker

from app.database import Base, get_db
from app.dependencies import get_current_user
from app.main import app

TEST_URL = "sqlite+aiosqlite:///:memory:"
USER_A = "layout-user-a"
USER_B = "layout-user-b"
BASE = "/api/v1/dashboard-layouts"

BLOCKS = [
    {"id": "b1", "type": "chart", "x": 10, "y": 20, "w": 300, "h": 200, "title": "趋势"},
    {"id": "b2", "type": "number", "x": 320, "y": 20, "w": 200, "h": 100, "title": "告警数"},
]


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


@pytest_asyncio.fixture
async def ac(db):
    async def override_db():
        yield db

    async def override_user():
        return SimpleNamespace(id=USER_A, username="a", role="user", tenant_id="t1")

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = override_user
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client
    app.dependency_overrides.clear()


def _as_user_b():
    async def _override():
        return SimpleNamespace(id=USER_B, username="b", role="user", tenant_id="t1")

    return _override


# ==================== 保存 / 读回 ====================

async def test_first_save_creates_version_1(ac):
    resp = await ac.put(f"{BASE}/tpl-001", json={"name": "园区总览", "blocks": BLOCKS})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["template_id"] == "tpl-001"
    assert body["version"] == 1
    assert body["blocks"] == BLOCKS  # 往返无损

    got = (await ac.get(f"{BASE}/tpl-001")).json()
    assert got["blocks"] == BLOCKS
    assert got["name"] == "园区总览"


async def test_list_and_delete(ac):
    await ac.put(f"{BASE}/tpl-a", json={"blocks": BLOCKS[:1]})
    await ac.put(f"{BASE}/tpl-b", json={"blocks": BLOCKS[1:]})
    listed = (await ac.get(BASE)).json()
    assert {x["template_id"] for x in listed} == {"tpl-a", "tpl-b"}

    assert (await ac.delete(f"{BASE}/tpl-a")).status_code == 204
    assert (await ac.get(f"{BASE}/tpl-a")).status_code == 404


async def test_get_missing_returns_404(ac):
    assert (await ac.get(f"{BASE}/not-exist")).status_code == 404


# ==================== 乐观锁 ====================

async def test_cas_update_increments_version(ac):
    first = (await ac.put(f"{BASE}/tpl-cas", json={"blocks": BLOCKS})).json()
    assert first["version"] == 1

    resp = await ac.put(
        f"{BASE}/tpl-cas",
        json={"blocks": BLOCKS[:1], "version": 1},
    )
    assert resp.status_code == 200, resp.text
    assert resp.json()["version"] == 2
    assert resp.json()["blocks"] == BLOCKS[:1]


async def test_cas_conflict_returns_409(ac):
    await ac.put(f"{BASE}/tpl-conf", json={"blocks": BLOCKS})  # version 1
    await ac.put(f"{BASE}/tpl-conf", json={"blocks": BLOCKS, "version": 1})  # → version 2

    # 仍基于 version 1 提交 → 冲突
    resp = await ac.put(f"{BASE}/tpl-conf", json={"blocks": BLOCKS, "version": 1})
    assert resp.status_code == 409, resp.text
    assert "版本" in resp.json()["detail"]


async def test_first_save_race_returns_409_not_500(ac, monkeypatch):
    """
    ★ P0-A2 回归：并发首次保存竞态必须转 **409**，不得暴露 500。

    真实竞态：两个请求都 `get_layout → None` 并各自 INSERT，后提交者撞
    `ix_dashboard_layout_owner_template` 唯一索引。这里用 monkeypatch 把
    「归属查询」强制返回 None 来**确定性复现竞态窗口**（避免依赖并发调度的不稳定性）。
    """
    from app.services import dashboard_layout_service as svc

    # 先占位（唯一键已被占用）
    await ac.put(f"{BASE}/tpl-race", json={"blocks": BLOCKS})

    async def _none(*_a, **_k):
        return None

    monkeypatch.setattr(svc, "get_layout", _none)

    resp = await ac.put(f"{BASE}/tpl-race", json={"blocks": BLOCKS[:1]})
    assert resp.status_code == 409, resp.text
    assert "并发" in resp.json()["detail"]

    monkeypatch.undo()
    listed = (await ac.get(BASE)).json()
    assert len([x for x in listed if x["template_id"] == "tpl-race"]) == 1


async def test_save_without_version_force_overwrites(ac):
    await ac.put(f"{BASE}/tpl-force", json={"blocks": BLOCKS})  # v1
    resp = await ac.put(f"{BASE}/tpl-force", json={"blocks": []})  # 不带 version
    assert resp.status_code == 200
    assert resp.json()["version"] == 2  # 覆盖但仍递增，保持可追溯
    assert resp.json()["blocks"] == []


# ==================== 归属隔离 ====================

async def test_isolation_between_users(ac):
    created = (await ac.put(f"{BASE}/tpl-iso", json={"blocks": BLOCKS})).json()

    app.dependency_overrides[get_current_user] = _as_user_b()

    assert (await ac.get(BASE)).json() == []
    assert (await ac.get(f"{BASE}/tpl-iso")).status_code == 404
    # 他人不能覆盖：B 保存同 template_id 会新建自己的记录，不动 A 的
    b_saved = (await ac.put(f"{BASE}/tpl-iso", json={"blocks": []})).json()
    assert b_saved["id"] != created["id"]
    assert b_saved["version"] == 1


async def test_delete_other_user_layout_404(ac):
    await ac.put(f"{BASE}/tpl-del", json={"blocks": BLOCKS})
    app.dependency_overrides[get_current_user] = _as_user_b()
    assert (await ac.delete(f"{BASE}/tpl-del")).status_code == 404


# ==================== 鉴权 ====================

async def test_unauthorized_without_token(client):
    """conftest 的 client 未 mock 认证 → 必须 401。"""
    assert (await client.get(BASE)).status_code == 401
    assert (await client.put(f"{BASE}/x", json={"blocks": []})).status_code == 401
