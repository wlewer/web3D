"""
3D/4D 录制棚持久化测试
======================
覆盖：档案 upsert/列表/删除/标星、乐观锁 409、用户隔离、用户状态读写隔离、鉴权 401。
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
USER_A = "oc-user-a"
USER_B = "oc-user-b"
PROFILES = "/api/v1/orbit-capture/profiles"
STATE = "/api/v1/orbit-capture/state"

SNAPSHOT = {
    "traj": {"mode": "spherical", "samplesPerRing": 24},
    "options": {"aspect": "16:9", "captureHeight": 1080},
    "rec": {"mode": "4dgs"},
    "recMode": "4dgs",
}
SUMMARY = {"mode": "4dgs", "cameras": 12, "passRate": 1, "frames": 80}


def profile_payload(**kw):
    body = {
        "model_key": "file:sha256:abc123",
        "model_name": "X Bot",
        "kind": "mesh",
        "snapshot": SNAPSHOT,
        "summary": SUMMARY,
        "runs": [{"at": 1, "mode": "4dgs", "frames": 80, "passRate": 1}],
        "frames": 80,
        "pass_rate": 1,
        "poster_data": "data:image/jpeg;base64,AAA",
        "gallery_data": ["data:image/jpeg;base64,BBB"],
    }
    body.update(kw)
    return body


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


def _user(uid, role="user"):
    async def _override():
        return SimpleNamespace(id=uid, username=uid, role=role, tenant_id="t1")

    return _override


@pytest_asyncio.fixture
async def ac(db):
    async def override_db():
        yield db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _user(USER_A)
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client
    app.dependency_overrides.clear()


async def test_profile_upsert_and_list(ac):
    resp = await ac.put(PROFILES, json=profile_payload())
    assert resp.status_code == 200, resp.text
    row = resp.json()
    assert row["model_key"] == "file:sha256:abc123"
    assert row["snapshot"]["recMode"] == "4dgs"
    assert row["version"] == 1

    listed = (await ac.get(PROFILES)).json()
    assert len(listed) == 1
    assert listed[0]["model_key"] == "file:sha256:abc123"


async def test_profile_cas_and_star(ac):
    first = (await ac.put(PROFILES, json=profile_payload())).json()
    updated = await ac.put(PROFILES, json=profile_payload(frames=100, version=1))
    assert updated.status_code == 200
    assert updated.json()["version"] == 2
    assert updated.json()["frames"] == 100

    conflict = await ac.put(PROFILES, json=profile_payload(version=1))
    assert conflict.status_code == 409

    starred = await ac.post(f"{PROFILES}/{first['id']}/star", json={"starred": True})
    assert starred.status_code == 200
    assert starred.json()["starred"] is True
    assert starred.json()["starred_at"] is not None


async def test_profile_user_isolation_and_delete(ac, db):
    a = (await ac.put(PROFILES, json=profile_payload())).json()

    app.dependency_overrides[get_current_user] = _user(USER_B)
    assert (await ac.get(PROFILES)).json() == []
    assert (await ac.delete(f"{PROFILES}/{a['id']}")).status_code == 404
    assert (await ac.post(f"{PROFILES}/{a['id']}/star", json={"starred": True})).status_code == 404

    app.dependency_overrides[get_current_user] = _user(USER_A)
    assert (await ac.delete(f"{PROFILES}/{a['id']}")).status_code == 204
    assert (await ac.get(PROFILES)).json() == []
    tombstones = (await ac.get(f"{PROFILES}/tombstones")).json()
    assert [t["model_key"] for t in tombstones] == ["file:sha256:abc123"]
    # 再次删除同一 id → 404；upsert 复活并清墓碑
    assert (await ac.delete(f"{PROFILES}/{a['id']}")).status_code == 404
    revived = await ac.put(PROFILES, json=profile_payload())
    assert revived.status_code == 200
    assert (await ac.get(PROFILES)).json()[0]["model_key"] == "file:sha256:abc123"
    assert (await ac.get(f"{PROFILES}/tombstones")).json() == []


async def test_state_put_get_and_isolation(ac):
    empty = (await ac.get(STATE)).json()
    assert empty["version"] == 0

    saved = await ac.put(STATE, json={
        "session": {"rec": {"mode": "4dgs"}},
        "locks": {"rig": ["cameraCount"]},
        "client_saved_at": 123456,
    })
    assert saved.status_code == 200, saved.text
    assert saved.json()["version"] == 1
    assert saved.json()["locks"]["rig"] == ["cameraCount"]

    got = (await ac.get(STATE)).json()
    assert got["session"]["rec"]["mode"] == "4dgs"
    assert got["client_saved_at"] == 123456

    stale = await ac.put(STATE, json={"session": {}, "locks": {}, "version": 99})
    assert stale.status_code == 409

    app.dependency_overrides[get_current_user] = _user(USER_B)
    other = (await ac.get(STATE)).json()
    assert other["version"] == 0
    assert other["session"] == {}


async def test_requires_login(client):
    assert (await client.get(PROFILES)).status_code == 401
    assert (await client.get(STATE)).status_code == 401
