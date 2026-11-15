"""一次性脚本：进程内发布指定场景（绕过登录，仅本地验证用）。用完可删。

用法：python tests/publish_scene_once.py <scene_id>
"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "backend"))

from app.database import async_session_maker  # noqa: E402
from app.models.user import User  # noqa: E402
from app.services import scene_service  # noqa: E402

ADMIN = User(id="local-admin", username="local_admin", role="admin", tenant_id=None)


async def main(scene_id: str) -> None:
    async with async_session_maker() as db:
        result = await scene_service.publish_scene(db, ADMIN, scene_id)
        print("PUBLISHED:", result)


if __name__ == "__main__":
    asyncio.run(main(sys.argv[1]))
