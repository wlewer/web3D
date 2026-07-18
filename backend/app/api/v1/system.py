"""
Web3D Backend - 系统状态接口
System health & info endpoints (no auth required)
"""
from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy import text
import socket
import platform

from app.database import get_db
from app.models.user import User
from app.dependencies import require_role

router = APIRouter()


@router.get("/ping", summary="服务器连通性测试", description="返回服务器信息和当前IP，用于小程序真机调试")
async def ping():
    """
    小程序真机调试必备 — 自动返回服务器IP
    """
    hostname = socket.gethostname()
    # 获取所有网卡IP
    ips = set()
    try:
        for info in socket.getaddrinfo(hostname, None):
            addr = info[4][0]
            if addr and not addr.startswith("127."):
                ips.add(addr)
    except Exception:
        pass

    return {
        "status": "ok",
        "server": hostname,
        "ip": list(ips) if ips else ["无法检测，请手动配置"],
        "platform": platform.system(),
        "python_version": platform.python_version()
    }


@router.get("/schema", summary="获取数据库表结构字典", description="返回所有表和字段信息，用于表字典页面")
async def get_schema(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """获取数据库所有表和字段的完整结构信息"""
    # 获取所有表名
    table_result = await db.execute(
        text("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")
    )
    tables_raw = table_result.fetchall()

    tables = []
    for (tname,) in tables_raw:
        # 获取每张表的字段信息
        col_result = await db.execute(text(f"PRAGMA table_info(\"{tname}\")"))
        columns_raw = col_result.fetchall()

        # 获取行数
        count_result = await db.execute(text(f"SELECT COUNT(*) FROM \"{tname}\""))
        row_count = count_result.scalar() or 0

        columns = []
        for col in columns_raw:
            cid, name, ctype, notnull, default_val, pk = col
            columns.append({
                "cid": cid,
                "name": name,
                "type": ctype,
                "nullable": not not notnull,  # 0=nullable, 1=not null
                "default": default_val,
                "is_pk": bool(pk),
            })

        # 获取建表SQL
        ddl_result = await db.execute(
            text(f"SELECT sql FROM sqlite_master WHERE type='table' AND name='{tname}'")
        )
        ddl_row = ddl_result.fetchone()
        ddl = ddl_row[0] if ddl_row else ""

        tables.append({
            "name": tname,
            "row_count": row_count,
            "columns": columns,
            "ddl": ddl,
        })

    # 获取视图
    view_result = await db.execute(
        text("SELECT name, sql FROM sqlite_master WHERE type='view' ORDER BY name")
    )
    views_raw = view_result.fetchall()
    views = [{"name": v[0], "sql": v[1]} for v in views_raw if v[1]]

    return {
        "tables": tables,
        "views": views,
        "total_tables": len(tables),
        "total_views": len(views),
        "total_rows": sum(t["row_count"] for t in tables),
    }
