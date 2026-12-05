#!/usr/bin/env python3
"""One-time backfill: index existing OpenSplat log files into opensplat_tasks."""
from __future__ import annotations

import json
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
    # 历史元数据里还有少量任务没有对应 .log 文件；一并入 DB，保证 fast 列表覆盖完整
    meta_path = LOGS / "tasks_meta.json"
    meta_inserted = 0
    if meta_path.is_file():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            meta = {}
        for uid, task in (meta or {}).items():
            if not isinstance(task, dict):
                continue
            if con.execute("select 1 from opensplat_tasks where uid=?", (uid,)).fetchone():
                continue
            ts = str(task.get("created_at") or task.get("started_at") or task.get("updated_at") or "")
            ts = ts.replace("T", " ").split(".")[0] or datetime.now().strftime("%Y-%m-%d %H:%M:%S")
            log = LOGS / f"{uid}.log"
            rel = f"logs/opensplat/{log.name}" if log.is_file() else None
            size = log.stat().st_size if log.is_file() else None
            con.execute(
                """insert into opensplat_tasks
                (uid,status,progress,step_info,phase,total_iters,message,task_type,engine,device,result_url,import_uid,created_at,updated_at,log_path,log_size,log_mtime)
                values (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    uid, str(task.get("status") or "unknown"), int(task.get("progress") or 0),
                    task.get("step_info"), task.get("phase"), task.get("total_iters"),
                    task.get("message"), task.get("task_type") or "train", task.get("engine") or "opensplat",
                    task.get("device"), task.get("result_url"), task.get("import_uid"), ts, ts,
                    rel, size, datetime.fromtimestamp(log.stat().st_mtime).strftime("%Y-%m-%d %H:%M:%S") if log.is_file() else None,
                ),
            )
            meta_inserted += 1
    con.commit()
    total = con.execute("select count(*) from opensplat_tasks").fetchone()[0]
    print({"updated": updated, "inserted": inserted, "meta_inserted": meta_inserted, "total": total})
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
