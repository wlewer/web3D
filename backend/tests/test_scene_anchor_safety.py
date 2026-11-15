"""
S2-3 锚点安全测试（前后端发布口径对齐 §7.16 落地验证）
====================================================
验证要点：
- 旧实锤：_derive_annotations 裸 float()，锚点脏值（非数字串/长度不足/None 项）⇒ 保存整单 500
- 修复后：_safe_anchor 容错（非法回退 (0,0,0) + warning），hotspot 与 note 两条派生路径全覆盖
- 集成：save_scene 带非法锚点 payload 保存成功（体检全绿 ≠ 500 的死结闭合）
- 正常锚点逐值保留（容错不误伤合法数据）
"""
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest_asyncio
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.database import Base
from app.models.scene import Scene, SceneAnnotation, SceneInstance  # noqa: F401 — 确保建表
from app.schemas.scene import SceneSave
from app.services import scene_service as svc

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


# ---------------------------------------------------------------- 纯函数层

def test_safe_anchor_normal_values_preserved():
    assert svc._safe_anchor([1.5, 2, 3]) == (1.5, 2.0, 3.0)
    assert svc._safe_anchor([-10, 0, 42]) == (-10.0, 0.0, 42.0)


def test_safe_anchor_dirty_values_fall_to_origin():
    # 非数字串 / 长度不足 / None / 非有限数 —— 旧实现这些全是 ValueError/IndexError ⇒ 500
    for dirty in (["abc", 1, 2], ["x"], None, [1, None, 3], [float("nan"), 0, 0], [float("inf"), 0, 0]):
        assert svc._safe_anchor(dirty) == (0.0, 0.0, 0.0), f"{dirty!r} 应回退原点"


def test_derive_annotations_never_raises_on_dirty_anchors():
    instances = [
        {"instanceId": "i1", "hotspot": {"seq": 1, "anchor": ["abc", 1, 2]},
         "notes": [{"id": "n1", "anchor": ["bad"]}]},
        {"instanceId": "i2", "hotspot": {"seq": 2, "anchor": None}, "notes": []},
    ]
    rows = svc._derive_annotations("s1", instances)   # 旧实现此处抛 ValueError
    by_id = {r.annotation_id: r for r in rows}
    assert len(rows) == 3
    assert (by_id["hotspot:i1"].anchor_x, by_id["hotspot:i1"].anchor_y, by_id["hotspot:i1"].anchor_z) == (0.0, 0.0, 0.0)
    assert (by_id["hotspot:i2"].anchor_x, by_id["hotspot:i2"].anchor_y, by_id["hotspot:i2"].anchor_z) == (0.0, 0.0, 0.0)
    assert (by_id["n1"].anchor_x, by_id["n1"].anchor_y, by_id["n1"].anchor_z) == (0.0, 0.0, 0.0)


# ---------------------------------------------------------------- 集成层（save_scene roundtrip）

async def test_save_scene_with_dirty_anchors_succeeds(db):
    """体检全绿但保存 500 的死结：非法锚点 payload 必须保存成功。"""
    scene = Scene(id="s1", name="锚点容错", status="draft", version=1)
    db.add(scene)
    await db.commit()
    instances = [
        {"instanceId": "i1", "model": {"modelId": "m1"},
         "hotspot": {"seq": 1, "anchor": ["not-a-number", 1, 2]},
         "notes": [{"id": "n1", "title": "A", "anchor": ["bad"]}]},
    ]
    doc = await svc.save_scene(db, USER, "s1", SceneSave(instances=instances, version=1))
    assert doc["instances"][0]["hotspot"]["anchor"] == ["not-a-number", 1, 2]  # 权威数据原样透传
    rows = (await db.execute(select(SceneAnnotation).where(SceneAnnotation.scene_id == "s1"))).scalars().all()
    assert len(rows) == 2
    for r in rows:
        assert (r.anchor_x, r.anchor_y, r.anchor_z) == (0.0, 0.0, 0.0)


async def test_save_scene_good_anchors_roundtrip(db):
    """容错不误伤：合法锚点逐值入库。"""
    scene = Scene(id="s2", name="合法锚点", status="draft", version=1)
    db.add(scene)
    await db.commit()
    instances = [
        {"instanceId": "i1", "model": {"modelId": "m1"},
         "hotspot": {"seq": 1, "anchor": [1.25, -2, 3]},
         "notes": [{"id": "n1", "title": "B", "anchor": [0.5, 0.5, 0.5]}]},
    ]
    await svc.save_scene(db, USER, "s2", SceneSave(instances=instances, version=1))
    rows = (await db.execute(select(SceneAnnotation).where(SceneAnnotation.scene_id == "s2"))).scalars().all()
    by_id = {r.annotation_id: r for r in rows}
    assert (by_id["hotspot:i1"].anchor_x, by_id["hotspot:i1"].anchor_y, by_id["hotspot:i1"].anchor_z) == (1.25, -2.0, 3.0)
    assert (by_id["n1"].anchor_x, by_id["n1"].anchor_y, by_id["n1"].anchor_z) == (0.5, 0.5, 0.5)
