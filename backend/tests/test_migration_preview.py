# -*- coding: utf-8 -*-
"""SQLite → PostgreSQL 迁移的"能不能真的用"回归

背景（2026-11-12 实测发现）：
  · `DEFAULT_SQLITE_PATH` 少上溯一级 → 指向 backend/app/web3d.db（不存在），
    导致预览永远 0 表、迁移直接 FileNotFoundError；
  · 目标为 SQLite 时没有拦截 → 会"自己迁自己"。
本文件把这两点钉成断言，防止再退化。
"""
import asyncio
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.database import migrate as M


def test_default_sqlite_path_points_to_backend_db():
    assert M.DEFAULT_SQLITE_PATH.replace("\\", "/").endswith("backend/web3d.db"), M.DEFAULT_SQLITE_PATH
    assert os.path.exists(M.DEFAULT_SQLITE_PATH)


def test_preview_lists_orm_tables_with_rows(monkeypatch, tmp_path):
    from sqlalchemy import create_engine, text

    db = tmp_path / "source.db"
    eng = create_engine(f"sqlite:///{db}")
    M.Base.metadata.create_all(eng)
    with eng.begin() as conn:
        conn.execute(text("INSERT INTO dev_item_tags (item_id, tag_id) VALUES ('i1', 't1')"))
    eng.dispose()
    monkeypatch.setattr(M, "DEFAULT_SQLITE_PATH", str(db))

    r = asyncio.run(M.preview_migration(pg_url="postgresql+asyncpg://u:p@127.0.0.1:5432/x"))
    assert r["source_exists"] is True
    assert not r.get("error")
    tabs = r["tables"]
    assert len(tabs) == len(M.Base.metadata.sorted_tables) > 10
    # 至少有一张表有数据（临时库里 dev_item_tags 有一行），且行数是真数
    with_rows = [t for t in tabs if (t.get("source_rows") or 0) > 0]
    assert with_rows, "源库应有数据表"
    missing = [t["table"] for t in tabs if not t["in_source"]]
    assert not missing, f"源库缺少 ORM 表（需先执行 schema 迁移）: {missing}"


def test_preview_rejects_sqlite_target():
    r = asyncio.run(M.preview_migration(pg_url="sqlite+aiosqlite:///x.db"))
    assert "PostgreSQL" in (r.get("error") or "")
    assert r["tables"], "即使目标非法，也应回源表清单供参考"


def test_migrate_refuses_sqlite_target():
    r = asyncio.run(M.migrate_sqlite_to_pg(pg_url="sqlite+aiosqlite:///x.db"))
    assert r["ok"] is False and "PostgreSQL" in r["error"]


def test_ops_migrate_job_rejects_non_pg():
    from app.services import ops_center as ops
    assert ops.start_migrate("mysql://x")["ok"] is False
    assert ops.start_migrate("postgresql://x", mode="bogus")["ok"] is False
