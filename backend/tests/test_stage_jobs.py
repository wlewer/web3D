"""P2 数字舞台任务队列：创建/列表/详情/取消、用户隔离、状态机。"""
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest_asyncio
from httpx import ASGITransport, AsyncClient
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import Base, get_db
from app.dependencies import get_current_user
from app.main import app
from app.models.stage_job import StageJob
from sqlalchemy import update

TEST_URL = "sqlite+aiosqlite:///:memory:"
BASE = "/api/v1/stage-jobs"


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


def _override(uid: str):
    async def _user():
        return SimpleNamespace(id=uid, username=uid, role="user", tenant_id="t1")
    return _user


async def _client(db, uid: str):
    async def override_db():
        yield db

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = _override(uid)
    return AsyncClient(transport=ASGITransport(app=app), base_url="http://test")


async def test_create_list_and_user_isolation(db):
    async with await _client(db, "user-a") as a:
        res = await a.post(BASE, json={"kind": "avatar", "input_url": "/uploads/a.mp4", "params": {"sec": 2}})
        assert res.status_code == 200
        job = res.json()["data"]
        assert job["status"] == "queued" and job["progress"] == 0
        job_id = job["id"]
        listed = await a.get(BASE)
        assert listed.status_code == 200
        assert listed.json()["total"] == 1

    async with await _client(db, "user-b") as b:
        assert (await b.get(BASE)).json()["total"] == 0
        assert (await b.get(f"{BASE}/{job_id}")).status_code == 404
        assert (await b.post(f"{BASE}/{job_id}/cancel")).status_code == 404


async def test_cancel_state_machine_and_filter(db):
    async with await _client(db, "user-a") as a:
        job_id = (await a.post(BASE, json={"kind": "avatar"})).json()["data"]["id"]
        first = await a.post(f"{BASE}/{job_id}/cancel")
        assert first.status_code == 200
        assert first.json()["data"]["status"] == "cancelled"
        again = await a.post(f"{BASE}/{job_id}/cancel")
        assert again.status_code == 409
        filtered = await a.get(BASE, params={"status": "cancelled"})
        assert filtered.json()["total"] == 1


async def test_invalid_kind_and_status(db):
    async with await _client(db, "user-a") as a:
        assert (await a.post(BASE, json={"kind": "unknown"})).status_code == 422
        assert (await a.get(BASE, params={"status": "weird"})).status_code == 422


async def test_cancel_running_and_reject_succeeded(db):
    async with await _client(db, "user-a") as a:
        running_id = (await a.post(BASE, json={"kind": "avatar"})).json()["data"]["id"]
        await db.execute(update(StageJob).where(StageJob.id == running_id).values(status="running"))
        await db.commit()
        res = await a.post(f"{BASE}/{running_id}/cancel")
        assert res.status_code == 200
        assert res.json()["data"]["status"] == "cancelled"

        done_id = (await a.post(BASE, json={"kind": "avatar"})).json()["data"]["id"]
        await db.execute(update(StageJob).where(StageJob.id == done_id).values(status="succeeded"))
        await db.commit()
        assert (await a.post(f"{BASE}/{done_id}/cancel")).status_code == 409
