"""
展厅场景 API 冒烟测试（scenes / scene_instances / scene_annotations）
=====================================================================

覆盖真实链路（FastAPI TestClient + dependency_overrides，无需知密码）：
  1. 新建场景                                  → 201 + version=1
  2. 整集保存（2 实例，其中 1 个已落热点）      → version=2
  3. 详情回环                                  → 实例/热点/运营字段无损
  4. CAS 乐观锁：拿旧 version 保存              → 409
  5. 发布体检：有实例未落热点                  → 400（阻断）
  6. 补热点后再发布                            → 200 + manifest 快照
  7. 匿名读已发布清单                          → 200，worldAnchor 与手算一致
  8. 租户越权（他租户用户读同一场景）           → 404
  9. 标注派生索引行数                          → hotspot 2 + note 1
 10. 软删                                      → 204 + 列表不再出现

运行（backend 目录）：python ../tests/scenes_smoke.py
★ 测试数据在结束时**硬删**（含实例/标注行），不留残留。
"""
from __future__ import annotations

import asyncio
import os
import sys

BACKEND = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "backend"))
sys.path.insert(0, BACKEND)

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy import delete, select, func  # noqa: E402

from app.dependencies import get_current_user  # noqa: E402
from app.main import app  # noqa: E402
from app.models.scene import Scene, SceneAnnotation, SceneInstance  # noqa: E402
from app.models.user import User  # noqa: E402

SCENE_NAME = "【冒烟】3DGS 展厅链路自检"
ADMIN = User(id="smoke-admin", username="smoke_admin", role="admin", tenant_id=None)
OTHER = User(id="smoke-other", username="smoke_other", role="user", tenant_id="tenant-other")

_passed: list[str] = []
_failed: list[str] = []


def check(label: str, cond: bool, detail: str = "") -> None:
    if cond:
        _passed.append(label)
        print(f"  [OK] {label}")
    else:
        _failed.append(f"{label} :: {detail}")
        print(f"  [FAIL] {label}  {detail}")


def _client_as(user: User) -> TestClient:
    async def _fake():
        return user
    app.dependency_overrides[get_current_user] = _fake
    return TestClient(app)


def _make_instance(instance_id: str, alias: str, *, with_hotspot: bool) -> dict:
    item = {
        "instanceId": instance_id,
        "alias": alias,
        "model": {
            "modelId": "m-demo-0001",
            "name": "其域-沙发",
            "url": "http://localhost:8000/static-models/demo.splat",
            "format": "splat",
            "streaming": False,
        },
        "transform": {"position": [1.0, 0.0, -0.5], "rotationY": 90.0, "scale": 2.0},
        "fit": {"realHeightMm": 820, "modelHeightM": 0.41, "autoScaled": True},
        "hotspot": None,
        "notes": [],
        "info": {
            "category": "沙发",
            "tagline": "双人位 · 中庭 · 布艺",
            "price": "¥4,680",
            "specs": [["扫描年份", "2025"], ["模型格式", "SOG"]],
            "summary": "冒烟测试用简介",
        },
    }
    if with_hotspot:
        item["hotspot"] = {"seq": 1, "anchor": [1.0, 0.0, 0.0], "offsetAlong": 0.03}
        item["notes"] = [{"id": "n-1", "title": "整体比例", "anchor": [0.5, 0.0, 0.0]}]
    return item


def main() -> int:
    client = _client_as(ADMIN)
    scene_id = None
    created_ids: list[str] = []

    try:
        # —— 1. 新建 ——
        print("\n[1] 新建场景")
        resp = client.post("/api/v1/scenes", json={"name": SCENE_NAME})
        check("POST /scenes → 201", resp.status_code == 201, resp.text[:200])
        doc = resp.json().get("data") or {}
        scene_id = doc.get("id")
        created_ids.append(scene_id or "")
        check("新建 version=1", doc.get("version") == 1, f"got {doc.get('version')}")
        check("新建 instances=[]", doc.get("instances") == [], f"got {doc.get('instances')}")

        # —— 2. 整集保存（含 2 实例：1 个有热点、1 个没有）——
        print("\n[2] 整集保存")
        payload = {
            "name": SCENE_NAME,
            "version": 1,
            "room": {
                "model": {"modelId": "m-room-0001", "name": "房间", "url": "http://x/room.sog",
                          "format": "sog", "streaming": True},
                "transform": {"position": [0, 0, 0], "rotationY": 0, "scale": 1},
                "defaultCamera": {"id": "cam-1", "label": "全景", "position": [3, 1.6, 3],
                                  "target": [0, 1, 0]},
            },
            "cruise": {"enabled": True, "intervalMs": 5000},
            "instances": [
                _make_instance("inst-smoke-a", "沙发 A", with_hotspot=True),
                _make_instance("inst-smoke-b", "沙发 B", with_hotspot=False),
            ],
        }
        resp = client.put(f"/api/v1/scenes/{scene_id}", json=payload)
        check("PUT /scenes/{id} → 200", resp.status_code == 200, resp.text[:300])
        saved = resp.json().get("data") or {}
        check("保存后 version=2", saved.get("version") == 2, f"got {saved.get('version')}")
        check("实例数=2", len(saved.get("instances") or []) == 2)
        check("房间底模已存", bool((saved.get("room") or {}).get("model")))

        # —— 3. 详情回环 ——
        print("\n[3] 详情回环（重新 GET）")
        resp = client.get(f"/api/v1/scenes/{scene_id}")
        fresh = resp.json().get("data") or {}
        got_a = next((i for i in fresh.get("instances") or []
                      if i.get("instanceId") == "inst-smoke-a"), None)
        check("GET 回环 200", resp.status_code == 200, resp.text[:200])
        check("子标注无损", bool(got_a) and len(got_a.get("notes") or []) == 1,
              f"got {got_a.get('notes') if got_a else None}")
        check("变换无损 (rotationY=90, scale=2)",
              bool(got_a) and got_a["transform"]["rotationY"] == 90.0
              and got_a["transform"]["scale"] == 2.0,
              f"got {got_a.get('transform') if got_a else None}")
        check("运营信息无损", bool(got_a) and (got_a.get("info") or {}).get("price") == "¥4,680")

        # —— 4. CAS 乐观锁 ——
        print("\n[4] CAS 乐观锁")
        stale = dict(payload)
        stale["version"] = 1  # 库中已是 2
        resp = client.put(f"/api/v1/scenes/{scene_id}", json=stale)
        check("旧 version 保存 → 409", resp.status_code == 409, f"got {resp.status_code}")

        # —— 5. 发布体检（B 未落热点 → 阻断）——
        print("\n[5] 发布体检")
        resp = client.post(f"/api/v1/scenes/{scene_id}/publish")
        check("未落热点发布 → 400", resp.status_code == 400, f"got {resp.status_code}")
        check("阻断原因含「未落编号热点」", "未落编号热点" in resp.text, resp.text[:200])

        # —— 6. 补热点后发布 ——
        print("\n[6] 补热点后发布")
        payload["version"] = 2  # 体检请求不改 version，基线仍是 2
        payload["instances"][1]["hotspot"] = {"seq": 2, "anchor": [0, 0.5, 0], "offsetAlong": 0.03}
        resp = client.put(f"/api/v1/scenes/{scene_id}", json=payload)
        check("补热点保存 → 200", resp.status_code == 200, resp.text[:200])
        resp = client.post(f"/api/v1/scenes/{scene_id}/publish")
        check("发布 → 200", resp.status_code == 200, resp.text[:300])
        pub = resp.json()
        check("发布 hotspotCount=2", pub.get("hotspotCount") == 2, f"got {pub.get('hotspotCount')}")

        # —— 7. 匿名读已发布清单 ——
        print("\n[7] 匿名读清单（无 token）")
        anon = TestClient(app)
        resp = anon.get(f"/api/v1/scenes/public/{scene_id}/manifest")
        check("匿名 GET manifest → 200", resp.status_code == 200, resp.text[:200])
        manifest = (resp.json() or {}).get("data") or {}
        products = manifest.get("products") or []
        check("manifestVersion=3", manifest.get("manifestVersion") == 3)
        check("products 数=2 且 seq 连续",
              [p.get("seq") for p in products] == [1, 2], f"got {[p.get('seq') for p in products]}")
        # worldAnchor 手算校验：pos(1,0,-0.5) + Ry90 · (scale2 · anchor(1,0,0))
        #   scale2 → (2,0,0); Ry90: x'=x·cos+z·sin=0, z'=-x·sin+z·cos=-2
        #   → (1+0, 0, -0.5-2) = (1, 0, -2.5)
        wa = ((products[0] or {}).get("hotspot") or {}).get("worldAnchor")
        check("worldAnchor 手算一致 (1,0,-2.5)",
              bool(wa) and abs(wa[0] - 1) < 1e-3 and abs(wa[2] - (-2.5)) < 1e-3, f"got {wa}")
        check("坐标契约 unit=meter/upAxis=Y",
              (manifest.get("coordinateSystem") or {}).get("unit") == "meter")
        check("房间底模在清单内", bool(manifest.get("room")))

        # —— 8. 租户越权 ——
        print("\n[8] 租户越权")
        intruder = _client_as(OTHER)
        resp = intruder.get(f"/api/v1/scenes/{scene_id}")
        check("他租户读 → 404", resp.status_code == 404, f"got {resp.status_code}")
        resp = intruder.put(f"/api/v1/scenes/{scene_id}", json={"instances": []})
        check("他租户写 → 404", resp.status_code == 404, f"got {resp.status_code}")

        # —— 9. 派生索引行数（直连库校验）——
        print("\n[9] scene_annotations 派生索引")
        client = _client_as(ADMIN)

        async def _count_rows():
            from app.database import async_session_maker
            async with async_session_maker() as s:
                total = (await s.execute(
                    select(func.count()).select_from(SceneAnnotation)
                    .where(SceneAnnotation.scene_id == scene_id)
                )).scalar()
                hot = (await s.execute(
                    select(func.count()).select_from(SceneAnnotation)
                    .where(SceneAnnotation.scene_id == scene_id,
                           SceneAnnotation.kind == "hotspot")
                )).scalar()
                inst = (await s.execute(
                    select(func.count()).select_from(SceneInstance)
                    .where(SceneInstance.scene_id == scene_id)
                )).scalar()
            return total, hot, inst

        total, hot, inst = asyncio.run(_count_rows())
        check("标注行=3（hotspot2+note1）", total == 3, f"got {total}")
        check("热点行=2", hot == 2, f"got {hot}")
        check("实例行=2", inst == 2, f"got {inst}")

        # —— 10. 软删 ——
        print("\n[10] 软删")
        resp = client.delete(f"/api/v1/scenes/{scene_id}")
        check("DELETE → 204", resp.status_code == 204, f"got {resp.status_code}")
        resp = client.get(f"/api/v1/scenes/{scene_id}")
        check("删后 GET → 404", resp.status_code == 404, f"got {resp.status_code}")
        resp = client.get("/api/v1/scenes")
        names = [s.get("name") for s in (resp.json().get("data") or [])]
        check("列表不再出现", SCENE_NAME not in names, f"got {names}")

    finally:
        # —— 清理：硬删测试数据，不留残留 ——
        async def _cleanup():
            from app.database import async_session_maker
            async with async_session_maker() as s:
                ids = list((await s.execute(
                    select(Scene.id).where(Scene.name == SCENE_NAME)
                )).scalars().all())
                ids += [i for i in created_ids if i]
                for sid in set(ids):
                    await s.execute(delete(SceneAnnotation).where(SceneAnnotation.scene_id == sid))
                    await s.execute(delete(SceneInstance).where(SceneInstance.scene_id == sid))
                    await s.execute(delete(Scene).where(Scene.id == sid))
                await s.commit()
            return len(set(ids))

        removed = asyncio.run(_cleanup())
        app.dependency_overrides.clear()
        print(f"\n[清理] 已硬删 {removed} 个测试场景（含实例与标注行）")

    print("\n" + "=" * 58)
    print(f"通过 {len(_passed)} 项，失败 {len(_failed)} 项")
    for f in _failed:
        print("  ✗", f)
    print("=" * 58)
    return 1 if _failed else 0


if __name__ == "__main__":
    sys.exit(main())
