"""幂等注册「临时产物清理」到后台导航（系统管理分组下）。

route=/admin/settings/outputs，component_key=OutputsCleanupPage（前端 registry 已注册）。
用法：cd backend && python scripts/seed_nav_menu_outputs.py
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
from app.database import async_session_maker

ROUTE = "/admin/settings/outputs"
COMPONENT_KEY = "OutputsCleanupPage"
LABEL = {"zh": "临时产物清理", "en": "Outputs Cleanup"}
PAGE_TITLE = "临时产物清理（outputs/）"
PARENT_ID = "f1012aab-74f0-41bc-99fa-4eacf01aaf7b"   # 系统管理
ICON = "DeleteOutlined"
SORT = 56


async def main() -> None:
    async with async_session_maker() as session:
        row = (await session.execute(text("SELECT id FROM nav_menus WHERE route=:r"), {"r": ROUTE})).first()
        if row:
            await session.execute(text("""UPDATE nav_menus SET label=:label, page_title=:pt, component_key=:ck,
                icon=:icon, parent_id=:pid, is_visible=1, is_hidden=0, sort_order=:sort WHERE id=:id"""), {
                "label": json.dumps(LABEL, ensure_ascii=False), "pt": PAGE_TITLE, "ck": COMPONENT_KEY,
                "icon": ICON, "pid": PARENT_ID, "sort": SORT, "id": row[0]})
            print(f"~ 已更新: {ROUTE}")
        else:
            await session.execute(text("""INSERT INTO nav_menus(
                id,parent_id,label,icon,route,page_title,scope,menu_type,component_key,perms,terminal,
                is_hidden,always_show,keep_alive,show_badge,route_params,sort_order,is_visible,auth_required,config
            ) VALUES(:id,:pid,:label,:icon,:route,:pt,'admin',1,:ck,NULL,'web',0,0,0,0,'{}',:sort,1,0,'{}')"""), {
                "id": str(uuid.uuid4()), "pid": PARENT_ID, "label": json.dumps(LABEL, ensure_ascii=False),
                "icon": ICON, "route": ROUTE, "pt": PAGE_TITLE, "ck": COMPONENT_KEY, "sort": SORT})
            print(f"+ 已插入: {ROUTE}")
        await session.commit()


if __name__ == "__main__":
    asyncio.run(main())
