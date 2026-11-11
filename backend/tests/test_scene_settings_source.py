"""场景级设置落库真源测试（2026-11-07 悬浮层 M0）
====================================================
钉的是 `panelCullM` 这条**曾经端到端失效**的链路：

    编辑器 RoomPanel 有输入框 → 但 saveScene 载荷里没有这个键
    → 后端又去读一个不存在的列（`getattr(scene, "panelCullM")`）
    → 清单恒 None → 前台恒回退 30m，且全链路零报错。

修复后的契约是「接口保持顶层 `panelCullM`，落库真源是 `scenes.data.panel.cullM`」，
两个写入口（只 PUT data 的调用方 / 只 PUT panelCullM 的调用方）必须收敛到同一格。
端到端证据见 tests/verify_scene_settings_roundtrip.py（改动前必须 FAIL）。
"""
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.models.scene import Scene, SceneInstance  # noqa: F401 — 确保建表
from app.schemas.scene import SceneSave
from app.services import scene_service as svc

USER = SimpleNamespace(id="u1", tenant_id=None, role="admin")


async def _new(db, scene_id="s-c1"):
    db.add(Scene(id=scene_id, name="设置真源", status="draft", version=1))
    await db.commit()
    return scene_id


@pytest.mark.asyncio
async def test_panel_cull_m_lands_in_scenes_data(db_session):
    """★ 顶层入参必须落到 data.panel.cullM（不是某个不存在的列）"""
    sid = await _new(db_session)
    doc = await svc.save_scene(db_session, USER, sid, SceneSave(panelCullM=12, version=1))
    assert doc["panelCullM"] == 12.0
    assert (doc["data"] or {}).get("panel", {}).get("cullM") == 12.0

    fresh = await svc.get_document(db_session, USER, sid)
    assert fresh["panelCullM"] == 12.0, "刷新即丢 = 输入框看起来没生效"


@pytest.mark.asyncio
async def test_two_write_paths_converge(db_session):
    """只 PUT data 的调用方与只 PUT panelCullM 的调用方写的是同一格，不分叉。"""
    sid = await _new(db_session)
    await svc.save_scene(db_session, USER, sid, SceneSave(data={"panel": {"cullM": 25}}, version=1))
    doc = await svc.get_document(db_session, USER, sid)
    assert doc["panelCullM"] == 25.0

    # 再来一次只发顶层：真源必须被覆盖，而不是留下"顶层新、data 旧"的双头状态
    doc2 = await svc.save_scene(db_session, USER, sid, SceneSave(panelCullM=40, version=doc["version"]))
    assert doc2["data"]["panel"]["cullM"] == 40.0
    assert doc2["panelCullM"] == 40.0


@pytest.mark.asyncio
async def test_unset_keeps_previous_value(db_session):
    """panelCullM 不传 = 保持原值（与 cruise/panels 的三态范式一致），不能被静默清成 30。"""
    sid = await _new(db_session)
    await svc.save_scene(db_session, USER, sid, SceneSave(panelCullM=18, version=1))
    doc = await svc.save_scene(db_session, USER, sid, SceneSave(name="改名", version=2))
    assert doc["data"]["panel"]["cullM"] == 18.0


@pytest.mark.asyncio
async def test_illegal_value_rejected_at_boundary(db_session):
    """非数值在 **Pydantic 边界**就被拒（422），压根进不到 service —— 这比"进来了再静默丢弃"好：
       调用方能立刻知道自己发错了，而不是收到 200 却发现值没变。"""
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        SceneSave(panelCullM="abc")

    # 越域的**数值**则在 service 收敛到 [0,500]，不写脏
    sid = await _new(db_session)
    await svc.save_scene(db_session, USER, sid, SceneSave(panelCullM=18, version=1))
    doc = await svc.save_scene(db_session, USER, sid, SceneSave(panelCullM=9001, version=2))
    assert doc["data"]["panel"]["cullM"] == 500.0


@pytest.mark.asyncio
async def test_other_data_keys_survive_cull_m_write(db_session):
    """写 cullM 不能顺手抹掉同列的 cards/overlay/twin/audioGuide（JSON 列原地改键的经典事故）。"""
    sid = await _new(db_session)
    seed = {
        "audioGuide": {"enabled": False},
        "cards": [{"id": "crd-1", "kind": "text", "text": "注意高温", "binding": {}}],
        "overlay": {"panelMode": "overlay"},
    }
    await svc.save_scene(db_session, USER, sid, SceneSave(data=seed, version=1))
    doc = await svc.save_scene(db_session, USER, sid, SceneSave(panelCullM=33, version=2))
    assert doc["data"]["audioGuide"] == {"enabled": False}
    assert len(doc["data"]["cards"]) == 1
    assert doc["data"]["overlay"] == {"panelMode": "overlay"}
    assert doc["data"]["panel"]["cullM"] == 33.0
