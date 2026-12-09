"""变更闸门独立菜单 seed（2026-12-09 拆分）；幂等，可重复执行。

背景：变更闸门原借宿在 /admin/dev-knowledge 页面内（dev-one 作者维护的文件），
导致「点击页签整条页签栏变形」的体验问题与双方共改冲突热区。拆为独立菜单：
  /admin/change-gate（任务管理分组，紧随「开发经验与规范」，sort=2）
归属（规范 v1.2 §5 修订）：ChangeGatePage/ChangeGatePanel = 维护者维护；
  DevKnowledgePage = 作者维护。旧 ?view=gate 深链由 DevKnowledgePage 重定向。
"""
from __future__ import annotations

import json
import logging
import sqlite3
import uuid
from pathlib import Path

# migrations → database → backend；唯一开发库 backend/web3d.db（勿用 backend/database/ 历史空壳）
DB = Path(__file__).resolve().parent.parent.parent / "web3d.db"

log = logging.getLogger(__name__)

ROUTE = "/admin/change-gate"
LABEL = {"zh": "变更闸门", "en": "Change Gate"}
COMPONENT_KEY = "ChangeGatePage"
SIBLING_ROUTE = "/admin/dev-knowledge"  # 用兄弟叶子反查分组节点 id（勿用 /admin/tasks 的 id——那是叶子自己，会把闸门挂成它的子菜单）
SORT_ORDER = 2
PAGE_TITLE = "变更闸门 · 本地变更单审计投影"
STABLE_ID = str(uuid.uuid5(uuid.NAMESPACE_URL, "web3d/nav-menus/change-gate/v1"))

# 参照兄弟菜单 /admin/dev-knowledge 的列形态（索引 0..8）
REF_COLS = ["icon", "auth_required", "config", "tenant_id", "always_show",
            "keep_alive", "show_badge", "debug_scope", "debug_enabled"]


def main() -> None:
    if not DB.exists():
        log.error("开发库不存在: %s", DB)
        raise SystemExit(1)
    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row
    c = conn.cursor()

    prow = c.execute("SELECT parent_id FROM nav_menus WHERE route=?", (SIBLING_ROUTE,)).fetchone()
    assert prow and prow["parent_id"], f"兄弟菜单 {SIBLING_ROUTE} 不存在或无 parent（先跑基础菜单 seed）"
    parent_id = prow["parent_id"]

    ref = c.execute(
        "SELECT " + ", ".join(REF_COLS) + " FROM nav_menus WHERE route=?",
        ("/admin/dev-knowledge",),
    ).fetchone()
    refv = {k: (ref[k] if ref else None) for k in REF_COLS} if ref else {k: None for k in REF_COLS}

    row = c.execute("SELECT id FROM nav_menus WHERE route=?", (ROUTE,)).fetchone()
    if row:
        # 幂等：只校正归位字段，不覆盖人工修订的其他内容
        c.execute(
            "UPDATE nav_menus SET parent_id=?, sort_order=?, menu_type=1, is_visible=1, "
            "is_hidden=0, is_published=1, scope='admin', terminal='web', component_key=? "
            "WHERE route=?",
            (parent_id, SORT_ORDER, COMPONENT_KEY, ROUTE),
        )
        log.info("菜单已存在，校正归位：%s (sort=%d)", ROUTE, SORT_ORDER)
    else:
        c.execute(
            "INSERT INTO nav_menus (id, parent_id, label, icon, route, page_title, "
            "page_component, sort_order, is_visible, auth_required, config, tenant_id, "
            "is_published, scope, menu_type, component_key, perms, redirect, terminal, "
            "is_hidden, always_show, keep_alive, show_badge, route_params, "
            "debug_scope, debug_enabled) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (
                STABLE_ID, parent_id, json.dumps(LABEL, ensure_ascii=False),
                refv["icon"], ROUTE, PAGE_TITLE, None, SORT_ORDER,
                1, refv["auth_required"], refv["config"], refv["tenant_id"],
                1, "admin", 1, COMPONENT_KEY, None, None, "web",
                0, refv["always_show"], refv["keep_alive"], refv["show_badge"], None,
                refv["debug_scope"], refv["debug_enabled"],
            ),
        )
        log.info("菜单已创建：%s (id=%s)", ROUTE, STABLE_ID)
    conn.commit()

    row = c.execute(
        "SELECT route, label, component_key, sort_order FROM nav_menus WHERE route=?",
        (ROUTE,),
    ).fetchone()
    label_raw = row["label"]
    label = json.loads(label_raw) if isinstance(label_raw, str) and label_raw.startswith("{") else label_raw
    assert row["component_key"] == COMPONENT_KEY, "component_key 未落库"
    print(f"OK {ROUTE} label={label} key={row['component_key']} sort={row['sort_order']}")
    conn.close()


async def seed():
    """后端启动自动接线入口（main.py 启动清单约定 await _mod.seed()）。
    脚本幂等（二次运行走 UPDATE 校正分支），启动时重复执行安全。"""
    main()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    main()
