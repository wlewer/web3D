"""幂等注册「可视范围渲染实验台」到 nav_menus（2026-10-30）

用途：把 `/vr-lab`（page_component=`vr-lab`）作为**后台可配置入口**挂到官网导航，
     避免在前端 App.tsx 里硬编码路由。前端只需在 `src/web-frontend/src/labs/registry.ts`
     注册表里有 `vr-lab` 一条，后台菜单即插即用。

★ 为什么 route 用 `/vr-lab` 而不是 `/app/vr-lab`：
  `/app/*` 在 nginx/vite 里被反向代理到后端静态目录（那里没有这个文件），
  刷新会 404；`/vr-lab` 走 SPA 回退（try_files → index.html），刷新安全。
  registry 里仍保留 `/app/vr-lab` 作为别名，但需要后端配 SPA 回退才可用。

用法（二选一）：
    cd backend && python scripts/seed_nav_menu_vr_lab.py                 # 插入/更新（可见）
    cd backend && python scripts/seed_nav_menu_vr_lab.py --hidden        # 插入但隐藏（仅直达）
    cd backend && python scripts/seed_nav_menu_vr_lab.py --remove        # 下线（置 is_visible=0）

说明：
    - 幂等：按 route 查重；已存在则只更新 page_component/config/page_title，不动 label 与排序。
    - 只动自己这一行，不碰其它菜单（vendors/SOURCES.md 的"禁止含糊清理"同款纪律）。
    - 更推荐随后在 /admin → 导航菜单 里做常态化调整（本脚本只是让新环境一次到位）。
"""
import asyncio
import json
import os
import sys
import uuid

# Windows 控制台 GBK 编码兜底（避免中文/emoji 打印失败）
if hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from sqlalchemy import text

from app.database import engine, async_session_maker

ROUTE = "/vr-lab"
PAGE_COMPONENT = "vr-lab"

# 后台可调的实验参数（前端 deviceBudget.parseVrLabConfig 的「服务器侧默认值」，
# URL 参数优先级更高；改这里 = 不改代码改实验口径）
CONFIG = {
    "enabled": True,
    "model": "/models/butterfly-ai.spz",
    "preset": "mobileMid",       # desktop | mobileHigh | mobileMid | mobileLow
    "budget_m": 0.8,             # 目标基元数（百万）
    "splat_scale": 0.6,
    "render_scale": 1.2,
    "sort_ms": 33,
    "clip_xy": 1.2,
    "cone0": 80,
    "cone1": 100,
    "cone_f": 0.5,
    "behind_f": 0.25,
    "grid": 1,
    "lod": True,
    "cull": True,
    "orbit": True,
    "probe": True,
}

LABEL = {"zh": "可视范围实验台", "en": "View Range Lab"}
PAGE_TITLE = "可视范围渲染实验台"


async def main() -> None:
    hidden = "--hidden" in sys.argv
    remove = "--remove" in sys.argv

    async with async_session_maker() as session:
        row = (await session.execute(
            text("SELECT id, is_visible FROM nav_menus WHERE route = :route"),
            {"route": ROUTE},
        )).first()

        if remove:
            if not row:
                print(f"{ROUTE} 不存在，无需下线")
            else:
                await session.execute(
                    text("UPDATE nav_menus SET is_visible = 0 WHERE id = :id"),
                    {"id": row[0]},
                )
                await session.commit()
                print(f"已下线 {ROUTE}（is_visible=0，仍可直接访问）✅")
            await engine.dispose()
            return

        config_json = json.dumps(CONFIG, ensure_ascii=False)

        if row:
            await session.execute(
                text("""
                    UPDATE nav_menus
                       SET page_component = :pc,
                           page_title = :title,
                           config = :config,
                           is_visible = :vis,
                           scope = 'website',
                           menu_type = 1
                     WHERE id = :id
                """),
                {
                    "pc": PAGE_COMPONENT,
                    "title": PAGE_TITLE,
                    "config": config_json,
                    "vis": 0 if hidden else 1,
                    "id": row[0],
                },
            )
            await session.commit()
            print(f"{ROUTE} 已存在（id={row[0]}），已更新 page_component/config/可见性 ✅")
        else:
            await session.execute(
                text("""
                    INSERT INTO nav_menus
                        (id, parent_id, label, icon, route, page_title, template_id,
                         page_component, sort_order, is_visible, auth_required, config,
                         scope, menu_type)
                    VALUES
                        (:id, NULL, :label, :icon, :route, :title, NULL,
                         :pc, :sort, :vis, 0, :config, 'website', 1)
                """),
                {
                    "id": str(uuid.uuid4()),
                    "label": json.dumps(LABEL, ensure_ascii=False),
                    "icon": "🧿",
                    "route": ROUTE,
                    "title": PAGE_TITLE,
                    "pc": PAGE_COMPONENT,
                    "sort": 90,
                    "vis": 0 if hidden else 1,
                    "config": config_json,
                },
            )
            await session.commit()
            print(f"已注册 {ROUTE} → page_component={PAGE_COMPONENT} ✅（is_visible={0 if hidden else 1}）")

    await engine.dispose()
    print("\n下一步：刷新前端 → 导航菜单出现「可视范围实验台」→ 点进即 /vr-lab")
    print("前端契约：src/web-frontend/src/labs/registry.ts 里必须有 id='vr-lab' 的注册项")


if __name__ == "__main__":
    asyncio.run(main())
