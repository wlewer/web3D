"""
场景数据面板测试（2026-09-18，融合方案 §5 落地验证）
====================================================
验证要点：
- build_manifest 面板派生：绑定引用透传 / worldAnchor 全链（实例局部 → 世界）/ 非法面板剔除
- 零破坏：无面板的旧场景清单**不含** panels 键（前台/缓存/快照消费方零感知）
- 匿名白名单代理取帧：发布快照即白名单；未发布/面板不存在一律 None（404）
- 永不白屏：数据源无帧 → 回退演示帧（fallback=True + error），不抛异常
- 整集保存：panels 落库 + to_document 读回
"""
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest
import pytest_asyncio
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import Base
from app.models.datasource import TwinDatasource
from app.models.scene import Scene, SceneInstance  # noqa: F401 — 确保建表
from app.schemas.scene import SceneSave
from app.services import scene_service as svc
from app.services.scene_manifest import build_manifest

TEST_URL = "sqlite+aiosqlite:///:memory:"

USER = SimpleNamespace(id="u1", tenant_id=None, role="admin")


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


def _scene(panels=None):
    return SimpleNamespace(
        id="s1",
        name="测试展厅",
        room={"model": {"modelId": "m-room"}},
        cruise={"enabled": False, "intervalMs": 4000},
        panels=panels,
    )


_INST = {
    "instanceId": "inst-1",
    "alias": "展台A",
    "model": {"modelId": "m1", "modelTransform": None},
    "transform": {"position": [1.0, 0.0, 2.0], "rotation": [0.0, 90.0, 0.0], "scale": 2.0},
    "fit": {},
    "hotspot": {"seq": 1, "anchor": [0.0, 0.0, 0.0]},
    "notes": [],
    "info": {},
}


# ==================== build_manifest 面板派生 ====================

def test_manifest_panels_world_anchor_and_binding_ref():
    panels = [
        {
            "id": "p1",
            "title": "展台A 实时温度",
            "component": "kpi",
            "instanceId": "inst-1",
            "anchor": [0.0, 1.0, 0.0],
            "size": {"w": 0.6, "h": 0.4},
            "binding": {
                "datasourceId": "ds-1",
                "fields": [{"label": "温度", "path": "env.temperature", "unit": "℃"}],
                "refreshMs": 1500,  # 低于下限 → 收敛到 2000
            },
        },
    ]
    manifest = build_manifest(_scene(panels), [_INST])
    out = manifest.get("panels") or []
    assert len(out) == 1
    p = out[0]
    # 绑定引用透传 + refreshMs 下限收敛
    assert p["binding"]["datasourceId"] == "ds-1"
    assert p["binding"]["refreshMs"] == 2000
    assert p["binding"]["fields"][0]["path"] == "env.temperature"
    # 世界锚点 = 摆放(1,0,2) ∘ 旋转90°∘缩放2 ∘ 局部(0,1,0) → (1, 2, 2)
    assert p["worldAnchor"] == [1.0, 2.0, 2.0]
    assert manifest["stats"]["panelCount"] == 1
    # 快照里只有绑定引用，绝无帧数据
    assert "rows" not in p["binding"] and "data" not in p["binding"]


def test_manifest_panels_scene_level_and_invalid_dropped():
    panels = [
        {"id": "p-world", "component": "line", "instanceId": None,
         "anchor": [3.0, 1.5, 0.0], "binding": {"datasourceId": "ds-2", "fields": []}},
        {"id": "p-bad", "binding": {"datasourceId": ""}},          # 缺数据源 → 剔除
        {"component": "kpi", "binding": {"datasourceId": "ds-1"}},  # 缺 id → 剔除
        "not-a-dict",                                              # 脏数据 → 剔除
    ]
    manifest = build_manifest(_scene(panels), [_INST])
    out = manifest.get("panels") or []
    assert [p["id"] for p in out] == ["p-world"]
    assert out[0]["instanceId"] is None
    assert out[0]["worldAnchor"] == [3.0, 1.5, 0.0]  # 场景级：anchor 即世界坐标


def test_manifest_without_panels_omits_key():
    """零破坏：旧场景（panels 空）清单不含 panels 键，消费方零感知。"""
    manifest = build_manifest(_scene(None), [_INST])
    assert "panels" not in manifest
    assert "panelCount" not in manifest["stats"]


# ==================== 匿名白名单代理取帧 ====================

async def _seed_published_scene(db, panels, ds_active=True, publish_token=None, inst=None):
    ds = TwinDatasource(id="ds-1", name="温控", type="ws", config_enc="", is_active=ds_active)
    db.add(ds)
    scene = Scene(
        id="s1", name="展厅", status="published", version=2,
        panels=panels,
        publish_token=publish_token,
        published_manifest=build_manifest(
            _scene(panels),
            [inst or _INST],
            generated_at="2026-09-18T00:00:00+00:00",
        ),
    )
    db.add(scene)
    await db.commit()


async def test_panel_frame_whitelist_and_fallback(db):
    panels = [{
        "id": "p1", "component": "kpi", "instanceId": "inst-1", "anchor": [0, 1, 0],
        "binding": {"datasourceId": "ds-1",
                    "fields": [{"label": "温度", "path": "env.temperature"}]},
    }]
    await _seed_published_scene(db, panels)

    frame = await svc.get_public_panel_frame(db, "s1", "p1")
    assert frame is not None
    # ws 数据源无帧 → 永不白屏：回退演示帧并带 error 说明
    assert frame["fallback"] is True and frame["error"]
    # fields 映射生效：frame.data 里以 label 为槽位
    assert "温度" in (frame.get("data") or {})

    # 白名单外 / 未发布 / 不存在 → 一律 None（API 层转 404，不泄露存在性）
    assert await svc.get_public_panel_frame(db, "s1", "p-none") is None
    assert await svc.get_public_panel_frame(db, "s-none", "p1") is None

    draft = Scene(id="s-draft", name="草稿", status="draft", panels=panels)
    db.add(draft)
    await db.commit()
    assert await svc.get_public_panel_frame(db, "s-draft", "p1") is None


async def test_panel_frame_publish_token_and_server_ts(db):
    """P1（数据源处理设计 v1.0 §5）：设置 publish_token 后强制校验；帧带 server_ts。"""
    panels = [{
        "id": "p1", "component": "kpi", "instanceId": "inst-1", "anchor": [0, 1, 0],
        "binding": {"datasourceId": "ds-1",
                    "fields": [{"label": "温度", "path": "env.temperature"}]},
    }]
    await _seed_published_scene(db, panels, publish_token="T0K3N")

    # 无 token / 错 token → 403（防 scene_id/panel_id 遍历）
    with pytest.raises(HTTPException) as no_tok:
        await svc.get_public_panel_frame(db, "s1", "p1")
    assert no_tok.value.status_code == 403
    with pytest.raises(HTTPException) as bad_tok:
        await svc.get_public_panel_frame(db, "s1", "p1", "wrong")
    assert bad_tok.value.status_code == 403

    # 正确 token → 通过；永不白屏（演示帧）+ server_ts（前端断连判定基准）
    frame = await svc.get_public_panel_frame(db, "s1", "p1", "T0K3N")
    assert frame is not None and frame["fallback"] is True
    assert frame.get("server_ts")

    # 未设置令牌的场景不校验（历史场景灰度兼容）：清空令牌后免 token 直取
    res = await db.execute(select(Scene).where(Scene.id == "s1"))
    sc = res.scalars().first()
    sc.publish_token = None
    await db.commit()
    frame2 = await svc.get_public_panel_frame(db, "s1", "p1")
    assert frame2 is not None and frame2.get("server_ts")


async def test_panel_frame_persists_and_history(db, monkeypatch):
    """P2（数据源处理设计 §7）：成功帧白名单字段自动落库 → panel-history 回填。"""
    panels = [{
        "id": "p1", "component": "line", "instanceId": "inst-1", "anchor": [0, 1, 0],
        "binding": {"datasourceId": "ds-1",
                    "fields": [{"label": "温度", "path": "env.temperature", "unit": "℃"}]},
    }]
    async def fake_fetch_raw(_ds, **_kw):
        return {"env": {"temperature": 22.5, "secret": "x"}}, None
    monkeypatch.setattr(svc, "fetch_raw", fake_fetch_raw)
    await _seed_published_scene(db, panels)

    frame = await svc.get_public_panel_frame(db, "s1", "p1")
    assert frame is not None and frame["fallback"] is False
    assert frame["data"]["温度"] == 22.5 and frame.get("server_ts")

    hist = await svc.get_public_panel_history(db, "s1", "p1", 5)
    assert hist is not None and hist.get("server_ts")
    s = hist["series"][0]
    assert s["label"] == "温度" and s["unit"] == "℃" and s["path"] == "env.temperature"
    assert len(s["points"]) == 1 and s["points"][0]["value"] == 22.5

    # 白名单外（secret）路径绝不入库；绑定路径恰好 1 点
    from app.models.metric_series import MetricSeries
    res = await db.execute(select(MetricSeries).where(MetricSeries.metric == "env.secret"))
    assert res.scalars().all() == []
    res2 = await db.execute(select(MetricSeries).where(MetricSeries.metric == "env.temperature"))
    assert len(res2.scalars().all()) == 1
    # 面板不存在 → None
    assert await svc.get_public_panel_history(db, "s1", "p-none") is None


# ==================== 实体下钻（S3.5：点商品 → 关联面板按实体取数） ====================

_INST_SCOPED = {**_INST, "info": {"entityId": "dev-42"}}


def test_manifest_product_entity_id_and_panel_scope():
    """快照契约：商品 entityId 只带合法字符（非法不进快照）；面板 entityScope='selected' 才透出。"""
    bad_inst = {**_INST, "info": {"entityId": "dev/evil"}}
    manifest = build_manifest(_scene([
        {"id": "p1", "component": "kpi", "instanceId": "inst-1", "anchor": [0, 1, 0],
         "binding": {"datasourceId": "ds-1", "entityScope": "selected", "fields": []}},
        {"id": "p2", "component": "kpi", "instanceId": "inst-1", "anchor": [0, 1, 0],
         "binding": {"datasourceId": "ds-1", "fields": []}},
    ]), [bad_inst])
    # 非法实体字符不进快照（前端也不会把它发出去）
    assert "entityId" not in manifest["products"][0]
    # 合法实体随快照固化
    ok = build_manifest(_scene([]), [_INST_SCOPED])
    assert ok["products"][0]["entityId"] == "dev-42"
    # 实体作用域：显式声明才透出，否则快照里连键都没有（零破坏）
    panels = {p["id"]: p for p in manifest["panels"]}
    assert panels["p1"]["binding"]["entityScope"] == "selected"
    assert "entityScope" not in panels["p2"]["binding"]


async def test_panel_frame_entity_scope_whitelist(db, monkeypatch):
    """实体下钻白名单：命中快照商品 entityId → 透传到取数；越权值 → 静默忽略（返帧不报错）。"""
    panels = [{
        "id": "p1", "component": "kpi", "instanceId": "inst-1", "anchor": [0, 1, 0],
        "binding": {"datasourceId": "ds-1", "entityScope": "selected",
                    "fields": [{"label": "温度", "path": "env.temperature"}]},
    }]
    seen = {}

    async def fake_fetch_raw(_ds, *, entity_id=None, **_kw):
        seen["entity_id"] = entity_id
        return {"env": {"temperature": 22.5}}, None

    monkeypatch.setattr(svc, "fetch_raw", fake_fetch_raw)
    await _seed_published_scene(db, panels, inst=_INST_SCOPED)

    # ① 命中白名单 → 真下钻（透传 + 帧内回显 entity_id）
    frame = await svc.get_public_panel_frame(db, "s1", "p1", None, "dev-42")
    assert seen["entity_id"] == "dev-42"
    assert frame is not None and frame["entity_id"] == "dev-42" and frame["fallback"] is False
    assert frame["data"]["温度"] == 22.5

    # ② 越权/失效实体 → 忽略（回退默认作用域；不 4xx、不白屏 —— 铁律优先）
    frame2 = await svc.get_public_panel_frame(db, "s1", "p1", None, "dev-evil")
    assert seen["entity_id"] is None
    assert frame2 is not None and frame2["entity_id"] is None


async def test_panel_frame_entity_scope_not_declared_ignored(db, monkeypatch):
    """未声明 entityScope 的面板：调用方传 entity_id 也一律忽略（零破坏 + 防越权）。"""
    panels = [{
        "id": "p1", "component": "kpi", "instanceId": "inst-1", "anchor": [0, 1, 0],
        "binding": {"datasourceId": "ds-1",
                    "fields": [{"label": "温度", "path": "env.temperature"}]},
    }]
    seen = {}

    async def fake_fetch_raw(_ds, *, entity_id=None, **_kw):
        seen["entity_id"] = entity_id
        return {"env": {"temperature": 22.5}}, None

    monkeypatch.setattr(svc, "fetch_raw", fake_fetch_raw)
    await _seed_published_scene(db, panels, inst=_INST_SCOPED)

    frame = await svc.get_public_panel_frame(db, "s1", "p1", None, "dev-42")
    assert seen["entity_id"] is None
    assert frame is not None and frame["entity_id"] is None


def test_sliding_window_limiter():
    """P2 限流器：窗口内超限拒绝 / key 隔离 / 滑出窗口恢复。"""
    from app.services.rate_limit import SlidingWindowLimiter
    lim = SlidingWindowLimiter(max_events=3, window_seconds=60)
    t0 = 1000.0
    assert lim.hit("ip1", now=t0)
    assert lim.hit("ip1", now=t0 + 1)
    assert lim.hit("ip1", now=t0 + 2)
    assert not lim.hit("ip1", now=t0 + 3)      # 第 4 次 → 拒绝
    assert lim.hit("ip2", now=t0 + 3)          # 其它 key 独立计数
    assert lim.hit("ip1", now=t0 + 61)         # 窗口滑出 → 恢复放行


def test_filter_panel_ids():
    """P2 WS：快照白名单过滤（保序去重 / 未知拒绝 / 空值跳过）。"""
    valid, rejected = svc.filter_panel_ids(
        [{"id": "p1"}, {"id": "p2"}], ["p2", "p1", "p1", "px", "", None],
    )
    assert valid == ["p2", "p1"]
    assert rejected == ["px"]


def test_public_ws_handshake_and_subscribe(monkeypatch):
    """P2 WS：4403/4404 握手拒绝 + subscribe 白名单 ack + 泵首帧。"""
    from fastapi.testclient import TestClient
    from starlette.websockets import WebSocketDisconnect

    from app.database import get_db
    from app.main import app

    async def _gen():
        yield object()

    app.dependency_overrides[get_db] = _gen
    client = TestClient(app)
    try:
        async def _forbidden(_db, _sid, token=None):
            raise HTTPException(status_code=403)

        monkeypatch.setattr(svc, "get_public_ws_context", _forbidden)
        with pytest.raises(WebSocketDisconnect) as ei:
            with client.websocket_connect("/api/v1/scenes/public/s1/ws"):
                pass
        assert ei.value.code == 4403

        async def _none(_db, _sid, token=None):
            return None

        monkeypatch.setattr(svc, "get_public_ws_context", _none)
        with pytest.raises(WebSocketDisconnect) as ei2:
            with client.websocket_connect("/api/v1/scenes/public/s1/ws"):
                pass
        assert ei2.value.code == 4404

        async def _ok(_db, _sid, token=None):
            return {"panel_ids": ["p1", "p2"]}

        async def _frame(_db, _sid, panel_id, token=None):
            return {"fallback": True, "data": {}, "server_ts": "2026-09-18T00:00:00"}

        monkeypatch.setattr(svc, "get_public_ws_context", _ok)
        monkeypatch.setattr(svc, "get_public_panel_frame", _frame)
        with client.websocket_connect("/api/v1/scenes/public/s1/ws") as ws:
            ws.send_json({"action": "subscribe", "panel_ids": ["p1", "px", "p2"]})
            ack = ws.receive_json()
            assert ack == {"type": "subscribed", "panel_ids": ["p1", "p2"], "rejected": ["px"]}
            first = ws.receive_json()          # 泵 2s 后首帧（p1 在前）
            assert first["type"] == "frame" and first["panel_id"] == "p1"
            assert first["data"]["fallback"] is True and first["data"]["server_ts"]
    finally:
        app.dependency_overrides.pop(get_db, None)


async def test_save_roundtrip_panels(db):
    scene = Scene(id="s2", name="草稿2", status="draft", version=1)
    db.add(scene)
    await db.commit()
    panels = [{"id": "p1", "component": "kpi", "instanceId": None, "anchor": [0, 0, 0],
               "binding": {"datasourceId": "ds-1", "fields": []}}]
    doc = await svc.save_scene(db, USER, "s2", SceneSave(panels=panels, version=1))
    assert doc["panels"] == panels
    fresh = await svc.get_document(db, USER, "s2")
    assert fresh["panels"] == panels
