"""一次性脚本：为缺热点的实例补默认热点（局部原点，seq 按顺序递增）后发布。
仅本地验证用，用完可删。用法：python tests/fix_hotspot_and_publish.py <scene_id>
"""
import asyncio
import json
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

from sqlalchemy import select  # noqa: E402

from app.database import async_session_maker  # noqa: E402
from app.models.scene import SceneInstance  # noqa: E402
from app.models.user import User  # noqa: E402
from app.services import scene_service  # noqa: E402

ADMIN = User(id="local-admin", username="local_admin", role="admin", tenant_id=None)


async def main(scene_id: str) -> None:
    async with async_session_maker() as db:
        rows = (await db.execute(
            select(SceneInstance).where(SceneInstance.scene_id == scene_id)
        )).scalars().all()
        seen: set = set()
        fixed = 0
        for row in rows:
            data = dict(row.data or {})
            hs = data.get("hotspot")
            if not hs:
                seq = 1
                while seq in seen:
                    seq += 1
                data["hotspot"] = {"seq": seq, "anchor": [0.0, 0.0, 0.0], "offsetAlong": 0.0}
                row.data = data
                seen.add(seq)
                fixed += 1
            elif hs.get("seq") in seen:
                seq = 1
                while seq in seen:
                    seq += 1
                hs["seq"] = seq
                row.data = data
                seen.add(seq)
                fixed += 1
            else:
                seen.add(int(hs.get("seq")))
        if fixed:
            await db.commit()
            print(f"FIXED hotspots: {fixed}")
        result = await scene_service.publish_scene(db, ADMIN, scene_id)
        print("PUBLISHED:", result)


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
