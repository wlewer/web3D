"""
「骨骼动态体系」菜单种子（规范 v2.0 第四章：新增后台菜单必须交付幂等 seed migration）

在 nav_menus(scope='admin') 中新增「骨骼动态体系」，挂在「模型环绕录制」
(/admin/media/orbit-capture) 的同一个父级下，路由 /admin/media/skeleton-motion。
前端 component_key = "SkeletonMotion" 对应 admin/core/menu/registry.ts 映射。

页面能力：一具绑骨人体 GLB（scripts/blender/gen_skeleton_human.py 用 Blender 5.3 生成）
+ 12 套动作（行走/跑步/拳击/功夫/太极/广播体操/开合跳/挥手/深蹲/踢腿/鞠躬/待机），
点击任一套即通过 AnimationMixer 播放——验证"任意骨骼人体静止态点哪套动哪套"。

幂等：route 已存在则跳过。仅用标准库 sqlite3。
用法（项目根目录）：
    .venv312/Scripts/python.exe backend/database/migrations/seed_skeleton_motion_menu.py
"""
import json
import sqlite3
import uuid
import os
import sys
import logging

logger = logging.getLogger(__name__)
logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')

ROUTE = "/admin/media/skeleton-motion"
SIBLING_ROUTE = "/admin/media/orbit-capture"
COMPONENT_KEY = "SkeletonMotion"
LABEL = {"zh": "骨骼动态体系", "en": "Skeleton Motion"}
ICON = "ClusterOutlined"
PAGE_TITLE = "骨骼动态体系"


def seed():
    db_path = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "web3d.db"))
    if not os.path.exists(db_path):
        logger.error(f"找不到数据库文件: {db_path}")
        sys.exit(1)

    conn = sqlite3.connect(db_path)
    cur = conn.cursor()
    try:
        cur.execute("SELECT COUNT(*) FROM nav_menus WHERE route = ?", (ROUTE,))
        if cur.fetchone()[0] > 0:
            logger.info(f"菜单 {ROUTE} 已存在，跳过（幂等）")
            return

        parent_id = None
        cur.execute("SELECT parent_id FROM nav_menus WHERE route = ?", (SIBLING_ROUTE,))
        row = cur.fetchone()
        if row and row[0]:
            parent_id = row[0]
            logger.info(f"按同级锚点 {SIBLING_ROUTE} 定位父级: {parent_id}")
        if not parent_id:
            logger.warning("未找到媒体组父级，将作为一级菜单（parent_id=null）")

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
        logger.info(f"已新增菜单 {ROUTE}（{LABEL['zh']}），parent={parent_id}，排序 {sort_order}")
    except Exception as e:
        conn.rollback()
        logger.error(f"种子失败: {e}")
        raise
    finally:
        conn.close()


if __name__ == "__main__":
    logger.info("开始灌入「骨骼动态体系」菜单...")
    seed()
    logger.info("完成!")
