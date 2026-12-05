#!/usr/bin/env python3
"""One-time backfill: index existing OpenSplat log files into opensplat_tasks."""
from __future__ import annotations

import sqlite3
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "backend" / "web3d.db"
LOGS = ROOT / "backend" / "logs" / "opensplat"


def main() -> int:
    con = sqlite3.connect(DB, timeout=30)
    con.row_factory = sqlite3.Row
    cols = {r["name"] for r in con.execute("pragma table_info(opensplat_tasks)")}
    required = {"log_path", "log_size", "log_mtime"}
    if not required.issubset(cols):
        raise SystemExit(f"missing columns {required - cols}; restart backend once so schema_sync adds them")

    updated = 0
    inserted = 0
    for log in sorted(LOGS.glob("*.log")):
        uid = log.stem
        stat = log.stat()
        rel = f"logs/opensplat/{log.name}"
        dt = datetime.fromtimestamp(stat.st_mtime).strftime("%Y-%m-%d %H:%M:%S")
        row = con.execute("select uid from opensplat_tasks where uid=?", (uid,)).fetchone()
        if row:
            con.execute(
                "update opensplat_tasks set log_path=?, log_size=?, log_mtime=? where uid=?",
                (rel, stat.st_size, dt, uid),
            )
            updated += 1
        else:
            con.execute(
                """insert into opensplat_tasks
                (uid,status,progress,message,task_type,engine,device,started_at,finished_at,created_at,updated_at,log_path,log_size,log_mtime)
                values (?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    uid, "unknown", 0, "历史日志索引（无任务元数据）", "train", "opensplat", "CPU",
                    dt, dt, dt, dt, rel, stat.st_size, dt,
                ),
            )
            inserted += 1
    con.commit()
    total = con.execute("select count(*) from opensplat_tasks").fetchone()[0]
    print({"updated": updated, "inserted": inserted, "total": total})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
