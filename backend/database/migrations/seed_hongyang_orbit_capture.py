"""
宏阳「模型环绕录制」菜单种子（外部开发者功能提交与合并规范 v2.0 · 第四章）

在 nav_menus(scope='admin') 中新增「模型环绕录制」菜单项，
挂在媒体组「视频转图片」(/admin/media/video-imgs) 的**同一个父级**下，路由 /admin/media/orbit-capture。
前端 component_key = "OrbitCapture" 对应 admin/core/menu/registry.ts 的映射（[HONGYANG] 标注）。

幂等：若 route 已存在则跳过（可反复执行）。
仅用标准库 sqlite3，无需 sqlalchemy。
写法对齐 seed_probe_tech_menu.py / seed_admin_menus.py。

用法（项目根目录）：
    .venv312/Scripts/python.exe backend/database/migrations/seed_hongyang_orbit_capture.py

规范依据：docs/09-规范标准/外部开发者功能提交与合并规范.md（v2.0）第四章——
新增后台菜单必须交付幂等 seed migration 脚本，合并即生效，不依赖维护者手工挂载。
"""
import json
import sqlite3
import uuid
import os
import sys
import logging

logger = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')

ROUTE = "/admin/media/orbit-capture"
SIBLING_ROUTE = "/admin/media/video-imgs"   # 同级锚点（媒体组：视频转图片）
COMPONENT_KEY = "OrbitCapture"              # 与 registry.ts 的 [HONGYANG] 注册一致
LABEL = {"zh": "模型环绕录制", "en": "Orbit Capture"}
ICON = "VideoCameraOutlined"
PAGE_TITLE = "模型环绕录制"


def seed():
    db_path = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "web3d.db"))
    if not os.path.exists(db_path):
        logger.error(f"❌ 找不到数据库文件: {db_path}")
        sys.exit(1)

    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    try:
        cur.execute("SELECT COUNT(*) FROM nav_menus WHERE route = ?", (ROUTE,))
        if cur.fetchone()[0] > 0:
            logger.info(f"✓ 菜单 {ROUTE} 已存在，跳过（幂等）")
            return

        # 优先用「视频转图片」的父级（媒体组）⇒ 严格同级；找不到则作为一级菜单
        parent_id = None
        cur.execute("SELECT parent_id FROM nav_menus WHERE route = ?", (SIBLING_ROUTE,))
        row = cur.fetchone()
        if row and row[0]:
            parent_id = row[0]
            logger.info(f"按同级锚点 {SIBLING_ROUTE} 定位父级: {parent_id}")
        if not parent_id:
            logger.warning("⚠ 未找到媒体组父级，将作为一级菜单（parent_id=null）")

        if parent_id:
            cur.execute(
                "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM nav_menus WHERE parent_id = ?",
                (parent_id,),
            )
        else:
            cur.execute("SELECT COALESCE(MAX(sort_order), 0) + 1 FROM nav_menus WHERE parent_id IS NULL")
        sort_order = cur.fetchone()[0] or 3

        cur.execute("""
            INSERT INTO nav_menus (
                id, parent_id, label, icon, route, page_title,
                scope, menu_type, component_key, perms, terminal,
                is_hidden, always_show, keep_alive, show_badge,
                route_params, sort_order, is_visible, auth_required, config
            ) VALUES (?,?,?,?,?,?, 'admin', 1, ?, NULL, 'web', 0,0,0,0, '{}', ?, 1, 0, '{}')
        """, (
            str(uuid.uuid4()),
            parent_id,
            json.dumps(LABEL, ensure_ascii=False),
            ICON,
            ROUTE,
            PAGE_TITLE,
            COMPONENT_KEY,
            sort_order,
        ))
        conn.commit()
        logger.info(f"✅ 已新增菜单 {ROUTE}（{LABEL['zh']}），parent={parent_id}，排序 {sort_order}")
    except Exception as e:
        conn.rollback()
        logger.error(f"❌ 种子失败: {e}")
        raise
    finally:
        conn.close()


if __name__ == "__main__":
    logger.info("开始灌入「模型环绕录制」菜单...")
    seed()
    logger.info("✅ 完成!")
