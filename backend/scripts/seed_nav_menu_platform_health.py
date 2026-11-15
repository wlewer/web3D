"""幂等注册「平台健康」到后台导航（scope=admin）。

用途：把 /admin/settings/platform-health 挂到「系统设置」分组下，作为后台自动化功能入口。
前端组件已注册在 src/web-frontend/src/admin/core/menu/registry.ts（component_key=PlatformHealthPage）。

用法（二选一）：
    cd backend && python scripts/seed_nav_menu_platform_health.py
    cd backend && python scripts/seed_nav_menu_platform_health.py --remove   # 隐藏（is_visible=0）

纪律：只按 route 操作自己这一行；已存在则只更新关键字段，不动其它菜单。
"""
import asyncio
import json
import os
import sys
import uuid

if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from sqlalchemy import text
from app.database import engine, async_session_maker

ROUTE = "/admin/settings/platform-health"
COMPONENT_KEY = "PlatformHealthPage"
LABEL = {"zh": "平台健康", "en": "Platform Health"}
PAGE_TITLE = "平台健康巡检（巡检/自愈/审计）"
PARENT_ID = "f1012aab-74f0-41bc-99fa-4eacf01aaf7b"   # 「系统设置」分组
ICON = "🩺"
SORT = 55


async def main() -> None:
    remove = "--remove" in sys.argv
    async with async_session_maker() as session:
        row = (await session.execute(
            text("SELECT id FROM nav_menus WHERE route = :route"), {"route": ROUTE})).first()
        if remove:
            if row:
                await session.execute(text("UPDATE nav_menus SET is_visible=0 WHERE id=:id"), {"id": row[0]})
                await session.commit()
                print(f"已隐藏 {ROUTE}（仍可直达）")
            else:
                print(f"{ROUTE} 不存在，无需处理")
            await engine.dispose()
            return
        if row:
            await session.execute(text("""
                UPDATE nav_menus SET label=:label, page_title=:title, component_key=:ck,
                       icon=:icon, scope='admin', menu_type=1, is_visible=1, auth_required=1,
                       parent_id=:pid, sort_order=:sort
                 WHERE id=:id
            """), {"label": json.dumps(LABEL, ensure_ascii=False), "title": PAGE_TITLE,
                   "ck": COMPONENT_KEY, "icon": ICON, "pid": PARENT_ID, "sort": SORT, "id": row[0]})
            await session.commit()
            print(f"{ROUTE} 已存在，已更新 ✅")
        else:
            await session.execute(text("""
                INSERT INTO nav_menus
                    (id, parent_id, label, icon, route, page_title, template_id, page_component,
                     component_key, sort_order, is_visible, auth_required, config, scope, menu_type)
                VALUES
                    (:id, :pid, :label, :icon, :route, :title, NULL, NULL,
                     :ck, :sort, 1, 1, '{}', 'admin', 1)
            """), {"id": str(uuid.uuid4()), "pid": PARENT_ID, "label": json.dumps(LABEL, ensure_ascii=False),
                   "icon": ICON, "route": ROUTE, "title": PAGE_TITLE, "ck": COMPONENT_KEY, "sort": SORT})
            await session.commit()
            print(f"已注册 {ROUTE} → component_key={COMPONENT_KEY} ✅")
    await engine.dispose()


if __name__ == "__main__":
    asyncio.run(main())
