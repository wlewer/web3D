#!/usr/bin/env python3
"""Import only the recording -> training tables from a closed-loop export.

Safety rules:
- the source may only contain the four allowed tables (+ export meta)
- existing target databases are never replaced
- --merge only creates missing allowed tables and inserts missing rows
- other business tables in the target are never read, written or dropped
"""
from __future__ import annotations

import argparse
import sqlite3
import sys
from pathlib import Path

TABLES = [
    "orbit_capture_profiles",
    "orbit_capture_sessions",
    "dev_model_runs",
    "opensplat_tasks",
]
PK = {
    "orbit_capture_profiles": "id",
    "orbit_capture_sessions": "id",
    "dev_model_runs": "id",
    "opensplat_tasks": "uid",
}


def ensure_allowed(source: sqlite3.Connection) -> list[str]:
    names = [
        r[0]
        for r in source.execute(
            "select name from sqlite_master where type='table' and name not like 'sqlite_%'"
        )
    ]
    extra = [n for n in names if n not in TABLES and n != "_closedloop_export_meta"]
    if extra:
        raise SystemExit(f"refuse: source contains non closed-loop tables: {extra}")
    missing = [t for t in TABLES if t not in names]
    if missing:
        raise SystemExit(f"refuse: source missing tables: {missing}")
    return names


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", required=True, help="web3d_closedloop.db")
    ap.add_argument("--target", required=True, help="target sqlite db (may not exist)")
    ap.add_argument(
        "--merge",
        action="store_true",
        help="allow an existing target; insert only missing loop rows",
    )
    args = ap.parse_args()

    src_path = Path(args.source).resolve()
    dst_path = Path(args.target).resolve()
    if not src_path.is_file():
        raise SystemExit(f"source not found: {src_path}")
    if dst_path.exists() and not args.merge:
        raise SystemExit(
            f"target exists, refuse to touch it: {dst_path} (use --merge for insert-only)"
        )

    source = sqlite3.connect(f"file:{src_path.as_posix()}?mode=ro", uri=True)
    ensure_allowed(source)
    created = not dst_path.exists()
    target = sqlite3.connect(dst_path)
    target.execute("begin")
    before = target.total_changes
    inserted = {}
    try:
        existing = {
            r[0]
            for r in target.execute(
                "select name from sqlite_master where type='table' and name not like 'sqlite_%'"
            )
        }
        for table in TABLES:
            ddl = source.execute(
                "select sql from sqlite_master where type='table' and name=?", (table,)
            ).fetchone()[0]
            if table not in existing:
                target.execute(ddl)
                for (idx_sql,) in source.execute(
                    "select sql from sqlite_master where type='index' and tbl_name=? and sql is not null",
                    (table,),
                ):
                    target.execute(idx_sql)
            cols = [r[1] for r in source.execute(f"pragma table_info({table})")]
            rows = source.execute(f"select * from {table}").fetchall()
            placeholders = ",".join("?" for _ in cols)
            target.executemany(
                f"insert or ignore into {table} ({','.join(cols)}) values ({placeholders})",
                rows,
            )
            inserted[table] = target.total_changes - before
            before = target.total_changes
        target.commit()
    except Exception:
        target.rollback()
        raise
    finally:
        target.close()
        source.close()

    print(
        f"{'created' if created else 'merged'} {dst_path} rows inserted: {inserted}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(main())
