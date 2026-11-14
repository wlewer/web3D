"""
探针技术库菜单种子（后台入口 · 与「UI 架构库」同级）

在 nav_menus(scope='admin') 中新增「探针技术库」菜单项，
挂在「UI 架构库」(/admin/ui-architecture) 的**同一个父级**下，路由 /admin/probe-tech。
前端 component_key = "ProbeTech" 对应 admin/core/menu/registry.ts 的映射。

幂等：若 route 已存在则跳过（可反复执行）。
仅用标准库 sqlite3，无需 sqlalchemy。

用法（项目根目录）：
    .venv312/Scripts/python.exe backend/database/migrations/seed_probe_tech_menu.py
"""
import json
import sqlite3
import uuid
import os
import sys
import logging

logger = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')

ROUTE = "/admin/probe-tech"
SIBLING_ROUTE = "/admin/ui-architecture"   # 同级锚点（UI 架构库）
PARENT_ROUTE = "/admin/templates-group"    # 期望父级（种子脚本里的分组路由）
COMPONENT_KEY = "ProbeTech"
LABEL = {"zh": "探针技术库", "en": "Probe Tech"}
ICON = "ExperimentOutlined"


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

        # 优先用「UI 架构库」的父级 ⇒ 严格同级；退而求其次用分组路由；最后作为一级菜单
        parent_id = None
        cur.execute("SELECT parent_id FROM nav_menus WHERE route = ?", (SIBLING_ROUTE,))
        row = cur.fetchone()
        if row and row[0]:
            parent_id = row[0]
            logger.info(f"按同级锚点 {SIBLING_ROUTE} 定位父级: {parent_id}")
        if not parent_id:
            cur.execute("SELECT id FROM nav_menus WHERE route = ?", (PARENT_ROUTE,))
            row = cur.fetchone()
            parent_id = row[0] if row else None
            if parent_id:
                logger.info(f"按分组路由 {PARENT_ROUTE} 定位父级: {parent_id}")
        if not parent_id:
            logger.warning("⚠ 未找到父级，将作为一级菜单（parent_id=null）")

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
            LABEL["zh"],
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
    logger.info("开始灌入「探针技术库」菜单...")
    seed()
    logger.info("✅ 完成!")
