"""
幂等 seed：注册 twin-dashboard 引擎 + 后台菜单入口（验证「菜单入口→引擎版本控制→iframe」链路）。

位置（用户可以对照）：
- 引擎：render_engines 表，engine_key='twin-dashboard'，engine_kind='iframe'，viewer_path='/app/twin-dashboard/index.html'
- 后台菜单入口：nav_menus 表，scope='admin'，component_key='TwinDashboard'，route='/admin/twin-dashboard'
  → 后台「菜单管理」(AdminMenuManagement, scope=admin) 新增一条 component_key=TwinDashboard 的记录即等效于此。

注意：INITIAL_ENGINES 仅当表空时 seed（dev 库已非空），故此处直接 INSERT 当前库，保证验证即可跑通。
运行：python tests/seed_twin_dashboard.py
"""
import json
import sqlite3
import sys
import uuid

DB = r"D:/HBuilderProjects/web3D/backend/web3d.db"

ENGINE = {
    "engine_key": "twin-dashboard",
    "version": "v0.1.0-beta",
    "display_name": "数字联动编辑器",
    "alias": "twin",
    "engine_kind": "iframe",
    "viewer_path": "/app/twin-dashboard/index.html",
    "status": "stable",
    "priority": 100,
}

MENU_ROUTE = "/admin/twin-dashboard"
MENU_LABEL = json.dumps({"zh": "数字联动编辑器", "en": "Digital Twin Editor"}, ensure_ascii=False)


def upsert_engine(conn: sqlite3.Connection) -> None:
    cur = conn.cursor()
    cur.execute(
        "SELECT id, status FROM render_engines WHERE engine_key=? AND version=?",
        (ENGINE["engine_key"], ENGINE["version"]),
    )
    row = cur.fetchone()
    if row:
        cur.execute(
            """UPDATE render_engines
               SET status=?, engine_kind=?, viewer_path=?, display_name=?, alias=?, is_active=1, priority=?
               WHERE engine_key=? AND version=?""",
            (ENGINE["status"], ENGINE["engine_kind"], ENGINE["viewer_path"], ENGINE["display_name"],
             ENGINE["alias"], ENGINE["priority"], ENGINE["engine_key"], ENGINE["version"]),
        )
        print(f"[engine] updated id={row[0]} status->stable")
    else:
        eid = uuid.uuid4().hex
        cur.execute(
            """INSERT INTO render_engines
               (id, engine_key, version, display_name, alias, engine_kind, viewer_path, is_active, status, priority, created_at)
               VALUES (?,?,?,?,?,?,?,1,?,?, datetime('now'))""",
            (eid, ENGINE["engine_key"], ENGINE["version"], ENGINE["display_name"], ENGINE["alias"],
             ENGINE["engine_kind"], ENGINE["viewer_path"], ENGINE["status"], ENGINE["priority"]),
        )
        print(f"[engine] inserted id={eid}")


def resolve_tenant_id(conn: sqlite3.Connection) -> str | None:
    """twin 菜单必须绑定到主租户，否则会被后端 tenant_filter 过滤掉（tenant_id=NULL 不显示）。

    优先取 'Default Tenant'，否则取 tenants 表第一行；都没有则返回 None（仅全新库首次 seed 用）。
    """
    cur = conn.cursor()
    row = cur.execute("SELECT id FROM tenants WHERE name='Default Tenant' LIMIT 1").fetchone()
    if row:
        return row[0]
    row = cur.execute("SELECT id FROM tenants LIMIT 1").fetchone()
    return row[0] if row else None


def upsert_menu(conn: sqlite3.Connection) -> None:
    cur = conn.cursor()
    tenant_id = resolve_tenant_id(conn)
    # NavMenu 中 auth_required / always_show / keep_alive / show_badge 是 nullable=False 的
    # Boolean 列且无 server_default；INSERT 时不显式给值会落 NULL，导致 Pydantic 响应校验
    # 500（Input should be a valid boolean）。这里统一给布尔安全值。
    auth_required = 0
    always_show = 0
    keep_alive = 0
    show_badge = 0
    cur.execute("SELECT id FROM nav_menus WHERE route=?", (MENU_ROUTE,))
    row = cur.fetchone()
    if row:
        cur.execute(
            """UPDATE nav_menus SET label=?, scope='admin', component_key='TwinDashboard',
               menu_type=1, terminal='web', is_hidden=0, is_visible=1, sort_order=99, tenant_id=?,
               auth_required=?, always_show=?, keep_alive=?, show_badge=?
               WHERE route=?""",
            (MENU_LABEL, tenant_id, auth_required, always_show, keep_alive, show_badge, MENU_ROUTE),
        )
        print(f"[menu] updated id={row[0]} tenant_id={tenant_id}")
    else:
        mid = uuid.uuid4().hex
        cur.execute(
            """INSERT INTO nav_menus
               (id, parent_id, label, route, scope, menu_type, component_key, terminal, is_hidden,
                is_visible, sort_order, tenant_id, auth_required, always_show, keep_alive, show_badge, created_at)
               VALUES (?, NULL, ?, ?, 'admin', 1, 'TwinDashboard', 'web', 0, 1, 99, ?, ?, ?, ?, ?, datetime('now'))""",
            (mid, MENU_LABEL, MENU_ROUTE, tenant_id, auth_required, always_show, keep_alive, show_badge),
        )
        print(f"[menu] inserted id={mid} tenant_id={tenant_id}")


def main() -> None:
    try:
        conn = sqlite3.connect(DB)
    except sqlite3.Error as e:
        print(f"[ERR] 无法连接数据库 {DB}: {e}", file=sys.stderr)
        sys.exit(1)
    try:
        upsert_engine(conn)
        upsert_menu(conn)
        conn.commit()
    finally:
        conn.close()
    print("[OK] twin-dashboard 引擎 + 后台菜单入口已就绪")


if __name__ == "__main__":
    main()
