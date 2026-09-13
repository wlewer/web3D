"""
前台「空间展厅」入口种子（官网导航 scope=website）

新增公开导航菜单项：空间展厅 → /spaces（列出全部已发布场景的卡片墙，
点击进入 /showroom?scene=<id> 预览）。幂等：route 已存在则跳过。

使用标准库 sqlite3（无需 sqlalchemy 依赖）。
用法（在 backend/ 目录下）：
    venv\\Scripts\\python.exe database/migrations/seed_space_halls_menu.py
"""
import json
import sqlite3
import uuid
import os
import sys

import logging

logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)

ROUTE = "/spaces"
COMPONENT_KEY = "space-halls"
LABEL = {"zh": "空间展厅", "en": "Space Halls"}


def seed():
    db_path = os.path.join(os.path.dirname(__file__), "..", "..", "web3d.db")
    db_path = os.path.abspath(db_path)
    if not os.path.exists(db_path):
        logger.error(f"❌ 找不到数据库文件: {db_path}")
        sys.exit(1)

    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    try:
        cur.execute("SELECT COUNT(*) FROM nav_menus WHERE route = ? AND scope = 'website'", (ROUTE,))
        if cur.fetchone()[0] > 0:
            logger.info(f"✓ 菜单 {ROUTE}（website）已存在，跳过")
            return

        # 排在「3D 展厅」之后：取当前 website 根菜单的最大 sort_order + 1
        cur.execute(
            "SELECT COALESCE(MAX(sort_order), 0) + 1 FROM nav_menus WHERE scope = 'website' AND parent_id IS NULL"
        )
        sort_order = cur.fetchone()[0] or 3

        cur.execute("""
            INSERT INTO nav_menus (
                id, parent_id, label, icon, route, page_title,
                scope, menu_type, page_component, perms, terminal,
                is_hidden, always_show, keep_alive, show_badge,
                route_params, sort_order, is_visible, auth_required, config
            ) VALUES (?,?,?,?,?,?, 'website', 1, ?, NULL, 'web', 0,0,0,0, '{}', ?, 1, 0, '{}')
        """, (
            str(uuid.uuid4()),
            None,
            json.dumps(LABEL, ensure_ascii=False),
            # ★ 官网 NavBar 把 icon 当**文字**渲染（非组件），留空避免出现"HomeOutlined 空间展厅"
            "",
            ROUTE,
            LABEL["zh"],
            COMPONENT_KEY,
            sort_order,
        ))
        conn.commit()
        logger.info(f"✅ 已新增官网菜单 {ROUTE}（{LABEL['zh']}），排序 {sort_order}")
    except Exception as e:
        conn.rollback()
        logger.error(f"❌ 种子失败: {e}")
        sys.exit(1)
    finally:
        conn.close()


if __name__ == "__main__":
    seed()
