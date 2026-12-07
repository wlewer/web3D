#!/usr/bin/env python3
"""Export only the task-center tables (tasks, runs, jobs) for review/merge."""
from __future__ import annotations

import argparse
import hashlib
import json
import sqlite3
import statistics
import sys
from collections import Counter
from datetime import datetime, timezone
from pathlib import Path

TABLES = ["ops_tasks", "ops_task_runs", "ops_jobs"]
PK = {"ops_tasks": "id", "ops_task_runs": "id", "ops_jobs": "id"}


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default="backend/web3d.db")
    ap.add_argument("--out", default="")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()
    src = Path(args.db).resolve()
    out = Path(args.out or f"data/task-center/{datetime.now().strftime('%Y-%m-%d')}").resolve()
    if out.exists() and any(out.iterdir()) and not args.force:
        raise SystemExit(f"output exists, refuse overwrite: {out}")
    (out / "tables").mkdir(parents=True, exist_ok=True)
    con = sqlite3.connect(f"file:{src.as_posix()}?mode=ro", uri=True)
    con.row_factory = sqlite3.Row
    counts, hashes = {}, {}
    for t in TABLES:
        rows = [dict(r) for r in con.execute(f"select * from {t} order by {PK[t]}")]
        p = out / "tables" / f"{t}.jsonl"
        with p.open("w", encoding="utf-8", newline="\n") as f:
            for row in rows:
                f.write(json.dumps(row, ensure_ascii=False, sort_keys=True, separators=(",", ":"), default=str) + "\n")
        counts[t] = len(rows)
        hashes[t] = sha256(p)

    tasks = [dict(r) for r in con.execute("select * from ops_tasks")]
    runs = [dict(r) for r in con.execute("select * from ops_task_runs")]
    jobs = [dict(r) for r in con.execute("select * from ops_jobs")]
    durations = [r["duration_ms"] for r in runs if isinstance(r.get("duration_ms"), (int, float))]
    summary = {
        "generated_at": datetime.now(timezone.utc).isoformat(),
        "tables": counts,
        "tasks": {
            "total": len(tasks),
            "enabled": sum(1 for t in tasks if t.get("enabled")),
            "handlers": dict(Counter(t.get("handler") or "?" for t in tasks)),
        },
        "runs": {
            "total": len(runs),
            "by_status": dict(Counter(r.get("status") or "?" for r in runs)),
            "by_mode": dict(Counter(r.get("mode") or "?" for r in runs)),
            "by_code": dict(Counter(r.get("code") or "?" for r in runs)),
            "duration_ms": {
                "n": len(durations),
                "median": round(statistics.median(durations), 1) if durations else None,
                "p95": round(sorted(durations)[max(0, int(len(durations) * 0.95) - 1)], 1) if durations else None,
                "max": max(durations) if durations else None,
            },
            "top_errors": [e for e, _ in Counter(
                (r.get("error") or "").strip() for r in runs if r.get("status") == "failed" and r.get("error")
            ).most_common(8)],
        },
        "jobs": {
            "total": len(jobs),
            "by_kind": dict(Counter(j.get("kind") or "?" for j in jobs)),
            "by_status": dict(Counter(j.get("status") or "?" for j in jobs)),
        },
    }
    (out / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")

    db = out / "task_center.db"
    if db.exists():
        db.unlink()
    dst = sqlite3.connect(db)
    dst.execute("attach database ? as src", (src.as_posix(),))
    for t in TABLES:
        ddl = con.execute("select sql from sqlite_master where type='table' and name=?", (t,)).fetchone()[0]
        dst.execute(ddl)
        for (idx,) in con.execute("select sql from sqlite_master where type='index' and tbl_name=? and sql is not null", (t,)):
            dst.execute(idx)
        dst.execute(f"insert into main.{t} select * from src.{t}")
    dst.execute("create table _task_center_export_meta(key text primary key, value text not null)")
    for k, v in {
        "schema": "web3d-task-center-export/v1",
        "generated_at": summary["generated_at"],
        "scope": "ops_tasks, ops_task_runs, ops_jobs only",
        "source_db": "backend/web3d.db",
    }.items():
        dst.execute("insert into _task_center_export_meta values(?,?)", (k, v))
    dst.commit()
    dst.execute("detach database src")
    dst.execute("vacuum")
    dst.close()
    con.close()
    (out / "manifest.json").write_text(json.dumps({
        "schema": "web3d-task-center-export/v1",
        "counts": counts,
        "jsonl_sha256": hashes,
        "db": db.name,
        "db_sha256": sha256(db),
        "excluded": ["all non-task business tables"],
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"out": str(out), "counts": counts, "summary": summary["runs"]["by_status"]}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
