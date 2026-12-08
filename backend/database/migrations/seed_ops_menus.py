"""
后台「任务管理 / 运维管理」菜单种子数据（scope='admin'）

幂等：按 route + scope 去重，已存在则跳过。
component_key 对应前端 core/menu/registry.ts 的 key（TaskCenterPage / OpsCenterPage）。
"""
import asyncio
import json
import sys
import uuid
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

import logging

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))
from app.config import settings  # noqa: E402

engine = create_async_engine(settings.DATABASE_URL, echo=False)
async_session_maker = async_sessionmaker(engine, expire_on_commit=False)

# (route, zh, en, icon, component_key, menu_type, sort)
OPS_MENUS = [
    ("/admin/tasks-group", "任务管理", "Tasks", "ThunderboltOutlined", None, 0, 7),
    ("/admin/tasks", "任务管理", "Task Center", "ThunderboltOutlined", "TaskCenterPage", 1, 0),
    ("/admin/dev-knowledge", "开发经验与规范", "Development Knowledge", "BookOutlined", "DevKnowledgePage", 1, 1),
    ("/admin/ops-group", "运维管理", "Ops", "CodeOutlined", None, 0, 8),
    ("/admin/ops", "运维管理", "Ops Center", "CodeOutlined", "OpsCenterPage", 1, 0),
]

PARENT = {"/admin/tasks": "/admin/tasks-group", "/admin/dev-knowledge": "/admin/tasks-group", "/admin/ops": "/admin/ops-group"}


async def seed():
    async with async_session_maker() as session:
        id_map: dict[str, str] = {}
        for route, zh, en, icon, comp, mtype, sort in OPS_MENUS:
            row = (await session.execute(
                text("SELECT id FROM nav_menus WHERE route=:r AND scope='admin'"), {"r": route}
            )).first()
            if row:
                id_map[route] = row[0]
                logger.info("  ~ 已存在，跳过: %s (%s)", route, zh)
                continue
            node_id = str(uuid.uuid4())
            id_map[route] = node_id
            parent_route = PARENT.get(route)
            parent_id = id_map.get(parent_route) if parent_route else None
            label = json.dumps({"zh": zh, "en": en}, ensure_ascii=False)
            await session.execute(text("""
                INSERT INTO nav_menus (
                    id, parent_id, label, icon, route, page_title,
                    scope, menu_type, component_key, perms, terminal,
                    is_hidden, always_show, keep_alive, show_badge,
                    debug_enabled, route_params, sort_order, is_visible, auth_required, config
                ) VALUES (
                    :id, :parent_id, :label, :icon, :route, :page_title,
                    'admin', :menu_type, :component_key, NULL, 'web',
                    0, 0, 0, 0,
                    0, :route_params, :sort_order, 1, 0, '{}'
                )
            """), {
                "id": node_id, "parent_id": parent_id, "label": label, "icon": icon,
                "route": route, "page_title": zh, "menu_type": mtype,
                "component_key": comp, "route_params": json.dumps({}, ensure_ascii=False),
                "sort_order": sort,
            })
            logger.info("  + %s (%s)", route, zh)
        await session.commit()
        logger.info("✅ 任务/运维菜单种子完成")


async def main():
    logger.info("=" * 56)
    logger.info("灌入「任务管理 / 运维管理」菜单（scope='admin'）…")
    await seed()
    logger.info("=" * 56)


if __name__ == "__main__":
    asyncio.run(main())
