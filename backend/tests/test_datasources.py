"""
数据源管理 + 统一数据帧测试（S1-0 / S1-1 / S1-2 / S1 质量加固）
================================================================
验证要点：
- 创建返回脱敏（密钥打码 ***），数据库密文 != 明文且可解密回原文
- 非密钥字段（endpoint）正常返回
- 用户隔离：他人看不到我的数据源（列表为空 / 详情 404）
- 更新时 config 缺省 = 保留原密钥；部分提交 = 键级合并；显式空 = 清除
- ★ 脱敏掩码 `***` 回填不会覆盖真实密钥（防静默数据丢失）
- ★ SSRF 防护：内网/环回/元数据地址/非 http(s) 协议在建时即 400
- 删除 204；类型校验（非法 type → 422）
- 连接测试：不可达 → ok False；ws 协议非法 → 建时 400；ws 合法 → ok True
- 数据帧：无数据源 → 200 + fallback=True（永不白屏）；fields 映射生效
- 未登录 → 401
"""
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest_asyncio
from httpx import AsyncClient, ASGITransport
from sqlalchemy import select
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker

from app.database import Base, get_db
from app.dependencies import get_current_user
from app.main import app
from app.models.datasource import TwinDatasource
from app.services.datasource_service import decrypt_config

TEST_URL = "sqlite+aiosqlite:///:memory:"
USER_A = "ds-user-a"
USER_B = "ds-user-b"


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
        return SimpleNamespace(id=USER_A, username="tester")

    app.dependency_overrides[get_db] = override_db
    app.dependency_overrides[get_current_user] = override_user
    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        yield client
    app.dependency_overrides.clear()


async def _row(db, ds_id: str) -> TwinDatasource:
    return (
        await db.execute(select(TwinDatasource).where(TwinDatasource.id == ds_id))
    ).scalar_one()


# ==================== S1-1 CRUD / 加密脱敏 ====================

async def test_create_masks_secret_and_encrypts(ac, db):
    resp = await ac.post(
        "/api/v1/datasources",
        json={
            "name": "园区 REST",
            "type": "rest",
            "config": {
                "endpoint": "https://api.example.com/metrics",
                "token": "sk-secret-1",
                "headers": {"Authorization": "Bearer sk-hdr-1"},
            },
            "refresh_interval": 10,
        },
    )
    assert resp.status_code == 201, resp.text
    body = resp.json()

    # 脱敏：密钥字段打码，非密钥字段保留
    assert body["has_secret"] is True
    assert body["config"]["token"] == "***"
    assert body["config"]["headers"]["Authorization"] == "***"
    assert body["config"]["endpoint"] == "https://api.example.com/metrics"
    assert "sk-secret-1" not in resp.text
    assert "sk-hdr-1" not in resp.text

    # 落库为密文，且可解密回原文
    row = await _row(db, body["id"])
    assert "sk-secret-1" not in (row.config_enc or "")
    assert decrypt_config(row.config_enc)["token"] == "sk-secret-1"
    assert row.created_by == USER_A


async def test_list_isolated_by_user(ac, db):
    created = (
        await ac.post(
            "/api/v1/datasources",
            json={"name": "A 的源", "type": "rest", "config": {"endpoint": "https://a.example.com/x"}},
        )
    ).json()

    async def override_user_b():
        return SimpleNamespace(id=USER_B, username="b")

    app.dependency_overrides[get_current_user] = override_user_b

    assert (await ac.get("/api/v1/datasources")).json() == []
    assert (await ac.get(f"/api/v1/datasources/{created['id']}")).status_code == 404


async def test_update_keeps_secret_when_config_absent(ac, db):
    created = (
        await ac.post(
            "/api/v1/datasources",
            json={"name": "原", "type": "rest", "config": {"endpoint": "https://x.example.com/1", "token": "tk-1"}},
        )
    ).json()

    resp = await ac.put(f"/api/v1/datasources/{created['id']}", json={"name": "改名", "refresh_interval": 15})
    assert resp.status_code == 200, resp.text
    assert resp.json()["name"] == "改名"
    assert resp.json()["refresh_interval"] == 15

    row = await _row(db, created["id"])
    assert decrypt_config(row.config_enc)["token"] == "tk-1"


async def test_update_partial_config_merges_secret(ac, db):
    """部分提交 config：未提交的键保留；显式空串 = 清除该键。"""
    created = (
        await ac.post(
            "/api/v1/datasources",
            json={"name": "合并", "type": "rest", "config": {"endpoint": "https://x.example.com/1", "token": "tk-keep"}},
        )
    ).json()

    resp = await ac.put(f"/api/v1/datasources/{created['id']}", json={"config": {"endpoint": "https://x.example.com/2"}})
    assert resp.status_code == 200, resp.text
    row = await _row(db, created["id"])
    cfg = decrypt_config(row.config_enc)
    assert cfg["endpoint"] == "https://x.example.com/2"
    assert cfg["token"] == "tk-keep"

    await ac.put(f"/api/v1/datasources/{created['id']}", json={"config": {"token": ""}})
    await db.refresh(row)
    assert "token" not in decrypt_config(row.config_enc)


async def test_update_ignores_mask_value(ac, db):
    """★ 前端把脱敏掩码 *** 原样回填 → 必须跳过，不得覆盖真实密钥。"""
    created = (
        await ac.post(
            "/api/v1/datasources",
            json={
                "name": "防覆盖",
                "type": "rest",
                "config": {
                    "endpoint": "https://x.example.com/1",
                    "token": "tk-real",
                    "headers": {"Authorization": "Bearer real-token"},
                },
            },
        )
    ).json()

    resp = await ac.put(
        f"/api/v1/datasources/{created['id']}",
        json={"config": {"token": "***", "headers": {"Authorization": "***"}}},
    )
    assert resp.status_code == 200, resp.text
    cfg = decrypt_config((await _row(db, created["id"])).config_enc)
    assert cfg["token"] == "tk-real"  # 未被 *** 覆盖
    assert cfg["headers"]["Authorization"] == "Bearer real-token"


async def test_delete_then_empty(ac):
    created = (
        await ac.post(
            "/api/v1/datasources",
            json={"name": "待删", "type": "rest", "config": {"endpoint": "https://x.example.com/2"}},
        )
    ).json()
    assert (await ac.delete(f"/api/v1/datasources/{created['id']}")).status_code == 204
    assert (await ac.get("/api/v1/datasources")).json() == []


async def test_invalid_type_rejected(ac):
    resp = await ac.post(
        "/api/v1/datasources", json={"name": "x", "type": "ftp", "config": {}}
    )
    assert resp.status_code == 422


# ==================== SSRF 防护（P0） ====================

async def test_create_rejects_ssrf_endpoints(ac):
    """内网/环回/元数据/非 http(s) 协议必须在建时被拒（400）。"""
    cases = [
        ("http://127.0.0.1:8000/api/v1/models", "rest"),          # 环回
        ("http://169.254.169.254/latest/meta-data/", "rest"),      # 云元数据
        ("http://10.0.0.5/internal", "rest"),                      # 私网
        ("http://192.168.1.10/router", "rest"),                    # 私网
        ("file:///etc/passwd", "rest"),                            # 非 http(s)
        ("http://localhost:8000/", "rest"),                        # 本机主机名
        ("ftp://example.com/live", "ws"),                          # ws 类型用非 ws/http 协议
    ]
    for endpoint, ds_type in cases:
        resp = await ac.post(
            "/api/v1/datasources",
            json={"name": f"blocked-{ds_type}", "type": ds_type, "config": {"endpoint": endpoint}},
        )
        assert resp.status_code == 400, f"{endpoint} 应被拒绝，实际 {resp.status_code}"


async def test_update_rejects_ssrf_endpoint(ac):
    created = (
        await ac.post(
            "/api/v1/datasources",
            json={"name": "改端点", "type": "rest", "config": {"endpoint": "https://x.example.com/1"}},
        )
    ).json()
    resp = await ac.put(
        f"/api/v1/datasources/{created['id']}",
        json={"config": {"endpoint": "http://127.0.0.1:22/"}},
    )
    assert resp.status_code == 400


# ==================== 连接测试 ====================

async def test_connection_test_paths(ac):
    # ① rest 不可达（公网域名 + 保留端口）→ ok False 且不抛异常
    #    （离线环境 DNS 解析失败同样归为 ok False）
    bad = (
        await ac.post(
            "/api/v1/datasources",
            json={
                "name": "bad",
                "type": "rest",
                "config": {"endpoint": "http://example.com:9/", "timeout": 2},
            },
        )
    ).json()
    r1 = (await ac.post(f"/api/v1/datasources/{bad['id']}/test")).json()
    assert r1["ok"] is False
    assert r1["error"]

    # ② ws 地址合法 → ok True（仅格式校验，不发网络请求）
    ws_ok = (
        await ac.post(
            "/api/v1/datasources",
            json={"name": "wsok", "type": "ws", "config": {"endpoint": "ws://example.com/live"}},
        )
    ).json()
    r2 = (await ac.post(f"/api/v1/datasources/{ws_ok['id']}/test")).json()
    assert r2["ok"] is True


# ==================== S1-2 统一数据帧 ====================

async def test_frames_fallback_without_datasource(ac):
    resp = await ac.get("/api/v1/dashboard/frames")
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["fallback"] is True
    assert body["error"]
    assert "env" in body["raw"]


async def test_frames_fields_mapping(ac):
    resp = await ac.get(
        "/api/v1/dashboard/frames", params={"fields": '{"温度":"env.temperature"}'}
    )
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert list(body["data"].keys()) == ["温度"]
    assert isinstance(body["data"]["温度"], (int, float))


async def test_frames_unknown_datasource_404(ac):
    resp = await ac.get("/api/v1/dashboard/frames", params={"datasource_id": "not-exist"})
    assert resp.status_code == 404


# ==================== 鉴权 ====================

async def test_unauthorized_without_token(client):
    """conftest 的 client 未 mock 认证 → 必须 401。"""
    resp = await client.get("/api/v1/datasources")
    assert resp.status_code == 401


# ==================== 时序清理（保留策略 / 级联） ====================

async def test_delete_cascades_metric_series(ac, db):
    """删除数据源应级联清掉它的时序点（防孤儿数据残留）。"""
    from app.services import metric_series_service as ms

    created = (
        await ac.post(
            "/api/v1/datasources",
            json={"name": "级联", "type": "rest", "config": {"endpoint": "https://x.example.com/1"}},
        )
    ).json()
    await ms.append_points(db, [{"metric": "m", "value": 1.0, "datasource_id": created["id"]}])
    assert len(await ms.query_series(db, datasource_id=created["id"])) == 1

    assert (await ac.delete(f"/api/v1/datasources/{created['id']}")).status_code == 204
    assert await ms.query_series(db, datasource_id=created["id"]) == []


async def test_purge_metrics_without_tenant_is_rejected(ac, db):
    """
    ★ P0-A1 回归：非管理员且**无租户上下文**时必须 403，且**数据一条都不能删**。

    原实现把 `tenant_id=None` 传给 service，命中「不过滤」分支 → **删除全库所有租户**
    的时序点（不可逆）。本用例锁死该行为不再发生。
    """
    from datetime import datetime, timezone

    from sqlalchemy import select

    from app.models.metric_series import MetricSeries
    from app.services import metric_series_service as ms

    await ms.append_points(
        db,
        [{"metric": "m", "value": 1.0, "entity_id": "e", "ts": datetime(2020, 1, 1, tzinfo=timezone.utc)}],
    )
    resp = await ac.post("/api/v1/dashboard/metrics/purge", params={"retention_days": 30})
    assert resp.status_code == 403, resp.text

    rows = (await db.execute(select(MetricSeries))).scalars().all()
    assert len(rows) == 1, "无租户上下文时绝不能删除任何时序点"


async def test_purge_metrics_tenant_scoped(ac, db):
    """非管理员有租户上下文时：仅清理本租户数据，返回 200 + scope=tenant。"""
    from datetime import datetime, timezone

    from sqlalchemy import select

    from app.dependencies import get_current_user
    from app.main import app
    from app.models.metric_series import MetricSeries

    old = datetime(2020, 1, 1, tzinfo=timezone.utc)
    db.add_all([
        MetricSeries(tenant_id="t1", entity_id="e1", metric="m", value=1.0, ts=old),
        MetricSeries(tenant_id="t2", entity_id="e2", metric="m", value=2.0, ts=old),
    ])
    await db.commit()

    async def _user_t1():
        return SimpleNamespace(id=USER_A, username="t1user", role="user", tenant_id="t1")

    app.dependency_overrides[get_current_user] = _user_t1

    resp = await ac.post("/api/v1/dashboard/metrics/purge", params={"retention_days": 30})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["deleted"] == 1
    assert body["scope"] == "tenant"

    remain = (await db.execute(select(MetricSeries))).scalars().all()
    assert [r.tenant_id for r in remain] == ["t2"], "只能清理本租户（t1），不得越权删 t2"


def test_entity_id_whitelist_blocks_injection():
    """★ P1-4 回归：entity_id 会拼进 URL，必须做白名单字符校验。"""
    from app.services.dashboard_frame_service import is_safe_entity_id

    assert is_safe_entity_id("pump-01")
    assert is_safe_entity_id("a.b_c:d")
    assert not is_safe_entity_id("a/b")      # 路径穿越
    assert not is_safe_entity_id("a?x=1")    # 查询注入
    assert not is_safe_entity_id("a@evil")   # 主机改写
    assert not is_safe_entity_id("a b")
    assert not is_safe_entity_id("")
    assert not is_safe_entity_id("a" * 65)   # 超长


# ==================== S3 实体下钻契约 ====================

def test_substitute_entity_placeholders():
    """`{entity_id}` 占位替换：有实体则替换，无实体则原样保留（不误替换为空）。"""
    from app.services.dashboard_frame_service import _substitute_entity, _substitute_params

    assert _substitute_entity("https://x/devices/{entity_id}/m", "pump-01") == "https://x/devices/pump-01/m"
    assert _substitute_entity("https://x/{entity_id}/m", None) == "https://x/{entity_id}/m"
    assert _substitute_entity("https://x/plain", "pump-01") == "https://x/plain"

    assert _substitute_params({"dev": "{entity_id}", "n": 1}, "e1") == {"dev": "e1", "n": 1}
    assert _substitute_params({"dev": "{entity_id}"}, None) == {"dev": "{entity_id}"}


async def test_frames_errors_when_placeholder_without_entity(ac, monkeypatch):
    """
    S3 契约：端点含 `{entity_id}` 占位但本次未提供实体 →
    必须**明确报错并降级**，而不是静默请求一个不含实体的地址。
    """
    from app.services import dashboard_frame_service as svc

    async def _passthrough(url, *, allow_ws=False):
        return url

    # 隔离 DNS（离线可复现）：只测占位分支
    monkeypatch.setattr(svc, "validate_endpoint_resolved", _passthrough)

    created = (
        await ac.post(
            "/api/v1/datasources",
            json={
                "name": "实体端点",
                "type": "rest",
                "config": {"endpoint": "https://api.example.com/devices/{entity_id}/metrics"},
            },
        )
    ).json()

    resp = await ac.get("/api/v1/dashboard/frames", params={"datasource_id": created["id"]})
    assert resp.status_code == 200, resp.text
    body = resp.json()
    assert body["fallback"] is True
    assert "entity_id" in (body["error"] or "")
