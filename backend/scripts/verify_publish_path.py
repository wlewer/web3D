"""一次性冒烟：验证「发布 = PUT 基础信息+渠道开关 + batch-review 审核通过」这条真实接口链路。

做法：临时插入一条 pending 模型行 → 生成 admin token → 调真实 HTTP 接口 → 校验 → 删除该行。
只碰自己插入的 __publish_smoke__ 行，不改动任何存量数据。
"""
import asyncio
import os
import sys
import uuid

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import httpx  # noqa: E402
from sqlalchemy import select, delete  # noqa: E402

from app.database import async_session_maker  # noqa: E402
from app.models.model import Model3D  # noqa: E402
from app.models.user import User  # noqa: E402
from app.core.security import create_access_token  # noqa: E402

BASE = "http://127.0.0.1:8000/api/v1"


async def main() -> int:
    mid = str(uuid.uuid4())
    async with async_session_maker() as s:
        # 清掉历史残留（上一次失败运行留下的同名行）
        await s.execute(delete(Model3D).where(Model3D.name == "__publish_smoke__"))
        admin = (await s.execute(select(User).where(User.role == "admin"))).scalars().first()
        if not admin:
            print("FAIL: no admin user")
            return 1
        s.add(Model3D(
            id=mid, name="__publish_smoke__", description=None, category="other",
            status="pending", model_url="/static/supersplat/_smoke.ply", format="ply",
            file_size=1, created_by=admin.id, data_source="official",
        ))
        await s.commit()
        token = create_access_token({"sub": admin.id, "role": admin.role})

    headers = {"Authorization": f"Bearer {token}"}
    failed = []
    public = None
    try:
        async with httpx.AsyncClient(timeout=30, trust_env=False) as c:
            r = await c.put(f"{BASE}/models/{mid}", json={
                "name": "__publish_smoke__", "description": "冒烟用详细介绍",
                "category": "art", "show_in_gallery": True, "show_in_mobile": True,
                "show_on_homepage": True, "homepage_added": True,
            }, headers=headers)
            if r.status_code != 200:
                failed.append(f"PUT {r.status_code} {r.text[:200]}")

            r2 = await c.post(f"{BASE}/models/batch-review",
                              json={"ids": [mid], "status": "approved"}, headers=headers)
            if r2.status_code != 200:
                failed.append(f"batch-review {r2.status_code} {r2.text[:200]}")

            r3 = await c.get(f"{BASE}/models/{mid}", headers=headers)
            if r3.status_code != 200:
                failed.append(f"GET {r3.status_code}")
            else:
                d = r3.json()
                checks = {
                    "status": (d.get("status"), "approved"),
                    "description": (d.get("description"), "冒烟用详细介绍"),
                    "category": (d.get("category"), "art"),
                    "show_in_gallery": (d.get("show_in_gallery"), True),
                    "show_in_mobile": (d.get("show_in_mobile"), True),
                    "show_on_homepage": (d.get("show_on_homepage"), True),
                    "reviewed_by": (bool(d.get("reviewed_by")), True),
                }
                for k, (got, want) in checks.items():
                    if got != want:
                        failed.append(f"field {k}: got={got!r} want={want!r}")

            # 审核通过后：前台公开列表按 id 查询应能取到（data=[该模型], total=1）
            public = await c.get(f"{BASE}/models/public", params={"id": mid})
            if public.status_code != 200:
                failed.append(f"public {public.status_code}")
            else:
                pj = public.json()
                if pj.get("total") != 1 or (pj.get("data") or [{}])[0].get("id") != mid:
                    failed.append(f"public lookup miss: total={pj.get('total')} data_ids={[x.get('id') for x in pj.get('data', [])]}")
    finally:
        async with async_session_maker() as s:
            await s.execute(delete(Model3D).where(Model3D.id == mid))
            await s.commit()
            left = (await s.execute(select(Model3D.id).where(Model3D.id == mid))).first()

    if left:
        failed.append("scratch row not deleted")
    print("public_lookup:", public.status_code,
          (public.json().get("total") if public.status_code == 200 else "n/a"))
    if failed:
        print("FAIL:", " | ".join(failed))
        return 1
    print("PASS: publish path (PUT + batch-review + fields) verified")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
