"""前端异常采集（frontend_errors）单测
验证要点：
- 新指纹入库；同指纹再次上报 = 归并（计数+1，不新增行）
- 敏感信息脱敏（token/api_key/sk-…/Bearer）
- kind 白名单（脏数据拒收）
- 路由归一（去掉 host 与 query）
- 列表/统计/状态标记可用
"""
import sqlite3
import sys
import os
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.services import frontend_errors as fe


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db = tmp_path / "fe.db"
    sqlite3.connect(db).close()
    monkeypatch.setattr(fe, "DB", db)
    assert fe.init()
    return db


def _rows(db):
    c = sqlite3.connect(db)
    c.row_factory = sqlite3.Row
    try:
        return [dict(r) for r in c.execute("SELECT * FROM frontend_errors")]
    finally:
        c.close()


def test_report_insert_and_merge(temp_db):
    r1 = fe.report([{"kind": "error", "message": "Cannot read properties of null",
                     "stack": "TypeError: x\n    at Foo.tsx:10:3", "route": "http://h/admin/models?x=1"}])
    assert r1["accepted"] == 1 and r1["merged"] == 0

    rows = _rows(temp_db)
    assert len(rows) == 1
    assert rows[0]["count"] == 1
    assert rows[0]["route"] == "/admin/models"  # host/query 已去掉

    # 同指纹再来一次：不新增行，计数 +1（把 last_bump 置 0 绕过 10s 节流）
    c = sqlite3.connect(temp_db)
    c.execute("UPDATE frontend_errors SET last_bump=0")
    c.commit(); c.close()
    r2 = fe.report([{"kind": "error", "message": "Cannot read properties of null",
                     "stack": "TypeError: x\n    at Foo.tsx:10:3", "route": "/admin/models"}])
    assert r2["merged"] == 1
    rows = _rows(temp_db)
    assert len(rows) == 1
    assert rows[0]["count"] == 2


def test_mask_secrets(temp_db):
    fe.report([{
        "kind": "api",
        "message": "request failed url=/x?token=abc123&api_key=sk-live-999 Authorization: Bearer eyJhbGciOi.xyz",
        "route": "/admin/ai/models",
    }])
    msg = _rows(temp_db)[0]["message"]
    assert "abc123" not in msg
    assert "sk-live-999" not in msg
    assert "eyJhbGciOi" not in msg


def test_kind_whitelist_and_empty_message(temp_db):
    r = fe.report([
        {"kind": "weird", "message": "x"},
        {"kind": "error", "message": ""},
        {"kind": "error", "message": "ok"},
    ])
    assert r["accepted"] == 1 and r["rejected"] == 2  # 只接受白名单 kind + 非空 message
    assert _rows(temp_db)[0]["message"] == "ok"


def test_list_stats_and_status(temp_db):
    fe.report([
        {"kind": "error", "message": "boomA", "route": "/a"},
        {"kind": "unhandledrejection", "message": "boomB", "route": "/b"},
    ])
    items = fe.list_errors(hours=24)
    assert len(items) == 2

    st = fe.stats(hours=24)
    assert st["total"] == 2 and st["open"] == 2 and st["events"] == 2
    assert st["kinds"]["error"] == 1

    fp = items[0]["fingerprint"]
    assert fe.set_status(fp, "resolved") is True
    assert fe.set_status(fp, "bogus") is False
    assert fe.list_errors(hours=24, status="resolved")[0]["fingerprint"] == fp
    assert len(fe.list_errors(hours=24, status="open")) == 1


def test_route_and_stack_normalization(temp_db):
    fe.report([{
        "kind": "resource",
        "message": "资源加载失败: <img> /x.png",
        "stack": "",
        "route": "https://host:5173/admin/settings/platform-health?tab=1#/x",
    }])
    row = _rows(temp_db)[0]
    assert row["route"] == "/admin/settings/platform-health"
    assert row["stack_top"] == ""


def test_report_endpoint_never_raises(temp_db):
    """接口层兜底：任何内部异常都必须返回 200 + accepted=0，不能把错误抛回前端。"""
    import asyncio
    from starlette.requests import Request
    from app.api.v1 import frontend_errors as api

    req = Request({"type": "http", "headers": [(b"user-agent", b"pytest-agent")]})

    body = api.ErrReportIn(items=[api.ErrItem(kind="error", message="页面崩了", route="/admin/x")])
    out = asyncio.run(api.report_errors(body, req, None))
    assert out["ok"] is True and out["accepted"] == 1

    # 模拟内部炸掉：即使服务层抛异常，接口也必须 200
    def boom(*_a, **_k):
        raise RuntimeError("db down")

    orig = fe.report
    fe.report = boom
    try:
        out2 = asyncio.run(api.report_errors(body, req, None))
        assert out2 == {"ok": True, "accepted": 0, "merged": 0, "rejected": 0}
    finally:
        fe.report = orig


# ---------------------------------------------------------------- 后端兜底采集
def test_report_backend_source(temp_db):
    fe.report([{"kind": "backend", "message": "GET /api/x → RuntimeError: boom",
                "route": "/api/x", "source": "backend"}])
    row = _rows(temp_db)[0]
    assert row["kind"] == "backend" and row["source"] == "backend"
    assert fe.stats()["sources"]["backend"] == 1


def test_capture_backend_helper_never_raises(monkeypatch):
    def boom(*_a, **_k):
        raise RuntimeError("db down")
    monkeypatch.setattr(fe, "report", boom)
    fe.capture_backend("backend", "x")   # 绝不抛出


def test_unhandled_exception_is_captured(temp_db, monkeypatch):
    """真实请求走中间件：未捕获异常 → 500 且进表（kind=backend, source=backend）。"""
    import asyncio
    from types import SimpleNamespace
    import httpx
    from app.main import app
    from app.dependencies import get_current_user

    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        id="00000000-0000-0000-0000-000000000001", username="admin", role="admin")
    try:
        async def call():
            transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
                return await c.post("/api/v1/system/errors/__selftest")
        resp = asyncio.run(call())
        assert resp.status_code == 500
    finally:
        app.dependency_overrides.pop(get_current_user, None)

    rows = _rows(temp_db)
    assert rows, "未捕获异常没有入库"
    assert rows[0]["kind"] == "backend" and rows[0]["source"] == "backend"
    assert "/api/v1/system/errors/__selftest" in rows[0]["route"]


def test_4xx_not_captured(temp_db, monkeypatch):
    """4xx 属业务语义，不应进异常表（避免噪声）。"""
    import asyncio
    import httpx
    from app.main import app

    async def call():
        transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
            return await c.get("/api/v1/no-such-endpoint-xyz")
    resp = asyncio.run(call())
    assert resp.status_code == 404
    assert _rows(temp_db) == []


def test_resolved_reopens_on_recurrence(temp_db):
    """已解决的问题再次出现必须回到 open（复发），否则会永久"假绿"。"""
    fe.report([{"kind": "error", "message": "boom", "route": "/x"}])
    fp = _rows(temp_db)[0]["fingerprint"]
    assert fe.set_status(fp, "resolved") is True

    c = sqlite3.connect(temp_db)
    c.execute("UPDATE frontend_errors SET last_bump=0")
    c.commit(); c.close()

    fe.report([{"kind": "error", "message": "boom", "route": "/x"}])
    assert _rows(temp_db)[0]["status"] == "open"


def test_silenced_not_reopened_by_recurrence(temp_db):
    """静默是人的决定，复发不应自动解除（只更新 last_seen/count）。"""
    fe.report([{"kind": "error", "message": "boom2", "route": "/y"}])
    fp = _rows(temp_db)[0]["fingerprint"]
    fe.set_status(fp, "silenced")

    c = sqlite3.connect(temp_db)
    c.execute("UPDATE frontend_errors SET last_bump=0")
    c.commit(); c.close()
    fe.report([{"kind": "error", "message": "boom2", "route": "/y"}])
    assert _rows(temp_db)[0]["status"] == "silenced"


def test_noise_exception_detection():
    assert fe.is_noise_exception(RuntimeError("No response returned."))
    assert fe.is_noise_exception(ConnectionResetError("x"))
    assert not fe.is_noise_exception(RuntimeError("boom"))


def test_client_disconnect_not_captured(temp_db):
    """客户端断开（No response returned）不得入库：否则用户关页面就能把巡检刷黄。"""
    import asyncio
    from types import SimpleNamespace
    import httpx
    from app.main import app
    from app.dependencies import get_current_user

    app.dependency_overrides[get_current_user] = lambda: SimpleNamespace(
        id="00000000-0000-0000-0000-000000000001", username="admin", role="admin")
    try:
        async def call():
            transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
            async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
                return await c.post("/api/v1/system/errors/__selftest?mode=noise")
        resp = asyncio.run(call())
        assert resp.status_code == 499
    finally:
        app.dependency_overrides.pop(get_current_user, None)
    assert _rows(temp_db) == []


# ---------------------------------------------------------------- 严重度与性能事件
def test_severity_mapping_is_single_source():
    assert fe.severity_of("backend", "backend") == "high"
    assert fe.severity_of("task", "backend") == "medium"
    assert fe.severity_of("api", "frontend") == "high"
    assert fe.severity_of("error", "frontend") == "medium"
    assert fe.severity_of("unhandledrejection") == "low"
    assert fe.severity_of("perf") == "low"
    # list 返回里必须带 severity（通知中心/巡检共用一套判定）
    fe.report([{"kind": "backend", "message": "boom", "route": "/api/x", "source": "backend"}])
    row = fe.list_errors(hours=24)[0]
    assert row["severity"] == "high"
    # ★ stats 只统计 status='open'：这条指纹可能之前被人工/巡检静默过（真实库里就是这样），
    #   这里显式置回 open，保证本用例不依赖历史状态（否则会随数据漂移假失败）。
    fe.set_status(row["fingerprint"], "open")
    assert fe.stats(hours=24)["max_severity"] == "high"


def test_capture_perf(temp_db):
    fe.capture_perf("GET", "/api/v1/slow", 3200, source="backend")
    row = _rows(temp_db)[0]
    assert row["kind"] == "perf" and row["source"] == "backend"
    assert "SLOW GET /api/v1/slow 3200ms" in row["message"]


def test_slow_request_middleware_captures(temp_db, monkeypatch):
    """阈值 SLOW_REQ_MS 调小后，普通请求也会被记为 perf（证明中间件真的在量）。"""
    import asyncio
    import httpx
    from app.main import app

    monkeypatch.setenv("SLOW_REQ_MS", "0")  # 进程内 404 可能 <1ms，用 0 保证命中

    async def call():
        transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
            return await c.get("/api/v1/no-such-endpoint-xyz")   # 404 也照样量耗时
    asyncio.run(call())
    rows = _rows(temp_db)
    assert any(r["kind"] == "perf" and r["route"] == "/api/v1/no-such-endpoint-xyz" for r in rows)


# ---------------------------------------------------------------- 上报限流（匿名防刷）
def test_rate_limit_requests_window():
    fe._RATE_STATE.clear()
    t = 1000.0
    for _ in range(fe._RATE_MAX_REQ):
        assert fe.rate_allow("ipA", 0, now=t) is True
    assert fe.rate_allow("ipA", 0, now=t) is False          # 超请求配额
    assert fe.rate_allow("ipA", 0, now=t + 61) is True      # 窗口滑过后恢复
    assert fe.rate_allow("ipB", 0, now=t) is True           # 不同来源互不影响


def test_rate_limit_new_fingerprint_quota():
    fe._RATE_STATE.clear()
    t = 2000.0
    assert fe.rate_allow("ipC", fe._RATE_MAX_NEW - 5, now=t) is True
    assert fe.rate_allow("ipC", 10, now=t) is False         # 新增指纹配额超限
    assert fe.rate_allow("ipC", 0, now=t) is True           # 纯请求仍可（但不会再新增指纹）


def test_report_endpoint_throttled(monkeypatch):
    """被限流时接口仍返回 200（采集不影响前端），但 accepted=0 且标记 throttled。"""
    import asyncio
    from starlette.requests import Request
    from app.api.v1 import frontend_errors as api

    monkeypatch.setattr(api.fe, "rate_allow", lambda *a, **k: False)
    req = Request({"type": "http", "headers": [], "client": ("1.2.3.4", 1234)})
    body = api.ErrReportIn(items=[api.ErrItem(kind="error", message="x")])
    out = asyncio.run(api.report_errors(body, req, None))
    assert out["ok"] is True and out["accepted"] == 0 and out.get("throttled") is True


def test_trusted_quota_is_higher():
    """登录用户的配额必须高于匿名（否则后台一个页面一次爆多条会被自己限流）。"""
    fe._RATE_STATE.clear()
    t = 3000.0
    for _ in range(fe._RATE_MAX_REQ):
        assert fe.rate_allow("ipT", 0, now=t) is True
    assert fe.rate_allow("ipT", 0, now=t) is False          # 匿名到顶
    # 登录态配额更高（1200）：换一个来源键，避免与匿名计数混在一起
    for _ in range(fe._RATE_MAX_REQ + 400):
        assert fe.rate_allow("ipT-trusted", 0, trusted=True, now=t) is True


def test_stats_separates_perf_from_errors(temp_db):
    fe.report([{"kind": "backend", "message": "boom", "route": "/api/x", "source": "backend"}])
    fe.capture_perf("GET", "/api/slow", 4000)
    st = fe.stats(hours=24)
    assert st["open_errors"] == 1 and st["open_perf"] == 1
    assert st["open"] == 1                      # 对外 open 只算异常，避免把慢请求当异常
    assert all(t["kind"] != "perf" for t in st["top"])   # top 不含 perf
