# -*- coding: utf-8 -*-
"""登记「3D空间编辑」后台菜单（2026-11-08，幂等可重复执行）

背景
----
`/admin/spatial-composer` 需要在 `nav_menus` 里有一条记录才会出现在侧边栏。
后台「新增菜单」表单不暴露 `route` 字段（用 component_key 推导），而 `NavMenu.route`
是 `nullable=False, unique=True` —— 手工点保存会被后端静默拦下
（界面报 `字段校验未通过：route Field required`）。因此用本脚本按既有约定直接落库。

取值约定（跟随同族入口「展厅场景编排」）
------------------------------------
· 父级 / scope / terminal 沿用 `/admin/scene-composer` 那一行
· sort_order = 参考行 + 1（让两个编辑入口相邻，便于对照）
· component_key = 'SpatialComposer'（前端 core/menu/registry.ts 已注册）
· icon = 'BoxPlotOutlined'（图标库已扩到 131 个，此名确定存在）

幂等：按 route 查；已存在则只校正 label/icon/component_key/is_visible/parent_id，不重复插入。

用法（二选一）：
    cd backend && python scripts/seed_nav_menu_spatial_composer.py
    cd backend && python scripts/seed_nav_menu_spatial_composer.py --remove   # 隐藏（is_visible=0）

纪律：只按 route 操作自己这一行；不动其它菜单。
"""
import asyncio
import os
import sys

# 允许从 backend/ 直接跑：把 backend 根目录加入 import path
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

# Windows 控制台默认 GBK，直接 print 中文/特殊符号会抛 UnicodeEncodeError 中断脚本
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

from sqlalchemy import select  # noqa: E402

from app.database import async_session_maker  # noqa: E402
from app.models.website_template import NavMenu  # noqa: E402

ROUTE = "/admin/spatial-composer"
REF_ROUTE = "/admin/scene-composer"
LABEL = {"zh": "3D空间编辑", "en": "3D Space Editor"}
ICON = "BoxPlotOutlined"
COMPONENT_KEY = "SpatialComposer"


async def main() -> int:
    remove = "--remove" in sys.argv
    async with async_session_maker() as db:
        ref = (await db.execute(select(NavMenu).where(NavMenu.route == REF_ROUTE))).scalars().first()
        cur = (await db.execute(select(NavMenu).where(NavMenu.route == ROUTE))).scalars().first()

        if ref is None:
            print(f"[warn] 参考入口 {REF_ROUTE} 不存在，回退为根级 admin 菜单")

        if remove:
            if cur is None:
                print(f"[skip] 未注册：{ROUTE}")
            else:
                cur.is_visible = False
                await db.commit()
                print(f"[hide] 已隐藏：{ROUTE}")
            return 0

        if cur is not None:
            cur.label = LABEL
            cur.icon = ICON
            cur.component_key = COMPONENT_KEY
            cur.page_title = "3D空间编辑"
            cur.is_visible = True
            if ref is not None:
                cur.parent_id = ref.parent_id
                cur.scope = ref.scope
                cur.terminal = ref.terminal
            print(f"[update] 已存在，已校正：{ROUTE} (id={cur.id})")
        else:
            row = NavMenu(
                route=ROUTE,
                label=LABEL,
                icon=ICON,
                page_title="3D空间编辑",
                scope=(ref.scope if ref is not None else "admin"),
                menu_type=1,
                component_key=COMPONENT_KEY,
                terminal=(ref.terminal if ref is not None else "web"),
                parent_id=(ref.parent_id if ref is not None else None),
                sort_order=((ref.sort_order or 0) + 1 if ref is not None else 99),
                is_visible=True,
                auth_required=True,
            )
            db.add(row)
            print(f"[insert] 新增菜单：{ROUTE}")

        await db.commit()

        # 回读校验（避免"提交了但没落库"这类静默失败）
        again = (await db.execute(select(NavMenu).where(NavMenu.route == ROUTE))).scalars().first()
        if again is None:
            print("[error] 回读失败：菜单未落库")
            return 1
        print(
            f"[ok] route={again.route} label={again.label} scope={again.scope} "
            f"component_key={again.component_key} parent_id={again.parent_id} "
            f"sort={again.sort_order} visible={again.is_visible}"
        )
        return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
