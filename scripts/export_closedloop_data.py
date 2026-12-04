#!/usr/bin/env python3
"""Export only the recording -> training closed-loop tables.

The output is a small standalone SQLite DB plus JSONL snapshots. It never
contains unrelated business tables (users, models_3d, annotations, scenes...).
"""
from __future__ import annotations

import argparse
import csv
import hashlib
import json
import sqlite3
import sys
from datetime import datetime, timezone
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
LINKED_RUN = """exists (
  select 1 from orbit_capture_sessions s
  where s.id = dev_model_runs.capture_session_id
     or s.import_uid = dev_model_runs.import_uid
)"""
LINKED_TASK = """(
  exists (
    select 1 from orbit_capture_sessions s
    where s.id = opensplat_tasks.capture_session_id
       or s.import_uid = opensplat_tasks.import_uid
  )
  or exists (
    select 1 from dev_model_runs r
    where r.uid = opensplat_tasks.uid
      and exists (
        select 1 from orbit_capture_sessions s2
        where s2.id = r.capture_session_id
           or s2.import_uid = r.import_uid
      )
  )
)"""
SELECT_SQL = {
    "orbit_capture_profiles": "select * from orbit_capture_profiles",
    "orbit_capture_sessions": "select * from orbit_capture_sessions",
    "dev_model_runs": f"select * from dev_model_runs where {LINKED_RUN}",
    "opensplat_tasks": f"select * from opensplat_tasks where {LINKED_TASK}",
}


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def table_ddl(con: sqlite3.Connection, table: str) -> str:
    row = con.execute(
        "select sql from sqlite_master where type='table' and name=?", (table,)
    ).fetchone()
    if not row or not row[0]:
        raise SystemExit(f"missing table: {table}")
    return row[0]


def index_ddl(con: sqlite3.Connection, table: str) -> list[str]:
    return [
        r[0]
        for r in con.execute(
            "select sql from sqlite_master where type='index' and tbl_name=? and sql is not null",
            (table,),
        )
        if r[0]
    ]


def json_default(value):
    if isinstance(value, bytes):
        return value.hex()
    return str(value)


def dump_jsonl(src: sqlite3.Connection, table: str, out: Path) -> int:
    base = SELECT_SQL[table]
    if " order by " in base.lower():
        cur = src.execute(base)
    else:
        cur = src.execute(f"{base} order by {PK[table]}")
    cols = [d[0] for d in cur.description]
    n = 0
    with out.open("w", encoding="utf-8", newline="\n") as f:
        for row in cur:
            f.write(
                json.dumps(
                    dict(zip(cols, row)),
                    ensure_ascii=False,
                    sort_keys=True,
                    default=json_default,
                    separators=(",", ":"),
                )
                + "\n"
            )
            n += 1
    return n


def build_summary(src: sqlite3.Connection, out: Path) -> int:
    session_cols = {r[1] for r in src.execute("pragma table_info(orbit_capture_sessions)")}
    run_cols = {r[1] for r in src.execute("pragma table_info(dev_model_runs)")}
    sql = """
        select r.uid as run_uid, r.status as run_status, r.gaussians,
               r.snapshot_json, r.model_sha256, r.capture_session_id, r.import_uid,
               s.id as session_id, s.import_uid as session_import_uid, s.status as session_status,
               s.frame_count, s.manifest_json, s.artifact_uri, s.artifact_sha256,
               p.model_name, p.model_key
        from dev_model_runs r
        left join orbit_capture_sessions s
          on s.id = coalesce(
               nullif(r.capture_session_id, ''),
               (select x.id from orbit_capture_sessions x
                 where x.import_uid = r.import_uid limit 1))
        left join orbit_capture_profiles p on p.id = s.profile_id
        order by r.created_at, r.uid
    """
    rows = src.execute(sql).fetchall()
    cols = [
        "model_name",
        "version",
        "note",
        "clip",
        "import_uid",
        "session_status",
        "frame_count",
        "run_uid",
        "run_status",
        "iters",
        "image_count",
        "seed",
        "seed_mode",
        "render_resolution",
        "psnr",
        "ssim",
        "gaussians",
        "artifact_sha256",
        "artifact_uri",
    ]
    with out.open("w", encoding="utf-8-sig", newline="") as f:
        w = csv.writer(f)
        w.writerow(cols)
        for row in rows:
            try:
                run_snap = json.loads(row[3] or "{}")
            except Exception:
                run_snap = {}
            try:
                manifest = json.loads(row[11] or "{}")
            except Exception:
                manifest = {}
            params = run_snap.get("params") or {}
            data = run_snap.get("data") or {}
            hold = run_snap.get("holdout_eval") or {}
            res = ""
            if hold.get("render_width"):
                res = f"{hold.get('render_width')}x{hold.get('render_height')}"
            w.writerow(
                [
                    row[14] or row[15] or "",
                    manifest.get("version") or "",
                    manifest.get("note") or "",
                    manifest.get("clip") or "",
                    row[8] or row[6] or "",
                    row[9] or "",
                    row[10] or "",
                    row[0],
                    row[1],
                    params.get("iters") or params.get("train_iters") or "",
                    data.get("image_count") or "",
                    params.get("seed") or "",
                    params.get("seed_mode") or params.get("seed_method") or "",
                    res,
                    hold.get("psnr") or "",
                    hold.get("ssim") or "",
                    row[2] or "",
                    row[4] or row[13] or "",
                    row[12] or "",
                ]
            )
    return len(rows)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default="backend/web3d.db")
    ap.add_argument("--out", default="")
    ap.add_argument("--force", action="store_true")
    args = ap.parse_args()

    src_path = Path(args.db).resolve()
    if not src_path.is_file():
        raise SystemExit(f"source db not found: {src_path}")
    out_dir = (
        Path(args.out)
        if args.out
        else Path("data/closedloop") / datetime.now().strftime("%Y-%m-%d")
    )
    out_dir = out_dir.resolve()
    if out_dir.exists() and any(out_dir.iterdir()) and not args.force:
        raise SystemExit(f"output exists, refuse to overwrite: {out_dir} (use --force)")
    (out_dir / "tables").mkdir(parents=True, exist_ok=True)

    src = sqlite3.connect(f"file:{src_path.as_posix()}?mode=ro", uri=True)
    src.row_factory = sqlite3.Row
    counts = {}
    hashes = {}
    for table in TABLES:
        n = dump_jsonl(src, table, out_dir / "tables" / f"{table}.jsonl")
        counts[table] = n
        hashes[table] = sha256_file(out_dir / "tables" / f"{table}.jsonl")

    export_db = out_dir / "web3d_closedloop.db"
    if export_db.exists():
        export_db.unlink()
    dst = sqlite3.connect(export_db)
    dst.execute("attach database ? as src", (src_path.as_posix(),))
    for table in TABLES:
        ddl = table_ddl(src, table)
        dst.execute(ddl)
        for idx in index_ddl(src, table):
            dst.execute(idx)
        sub = SELECT_SQL[table].replace(
            f"from {table}", f"from src.{table}"
        )
        for src_table in ("orbit_capture_sessions", "dev_model_runs"):
            sub = sub.replace(
                f"from {src_table} ", f"from src.{src_table} "
            ).replace(
                f"from {src_table}\n", f"from src.{src_table}\n"
            )
        dst.execute(f"insert into main.{table} {sub}")
    dst.execute(
        """create table _closedloop_export_meta(
             key text primary key, value text not null)"""
    )
    generated_at = datetime.now(timezone.utc).isoformat()
    meta = {
        "schema": "web3d-closedloop-export/v1",
        "generated_at": generated_at,
        "source_db": "backend/web3d.db",
        "scope": "recording->training only",
        "tables": ",".join(TABLES),
    }
    dst.executemany(
        "insert into _closedloop_export_meta(key,value) values(?,?)", meta.items()
    )
    dst.commit()
    dst.execute("detach database src")
    dst.execute("vacuum")
    dst.close()

    exp = sqlite3.connect(f"file:{export_db.as_posix()}?mode=ro", uri=True)
    summary_rows = build_summary(exp, out_dir / "loop_summary.csv")
    exp.close()

    manifest = {
        "schema": "web3d-closedloop-export/v1",
        "generated_at": generated_at,
        "source_db": "backend/web3d.db",
        "source_db_size": src_path.stat().st_size,
        "output_db": export_db.name,
        "output_db_size": export_db.stat().st_size,
        "output_db_sha256": sha256_file(export_db),
        "tables": {
            t: {
                "rows": counts[t],
                "jsonl": f"tables/{t}.jsonl",
                "jsonl_sha256": hashes[t],
                "columns": [r[1] for r in src.execute(f"pragma table_info({t})")],
            }
            for t in TABLES
        },
        "summary": {"file": "loop_summary.csv", "rows": summary_rows},
        "excluded": [
            "users / auth / tenant tables",
            "models_3d / model_annotations / model_likes / model_categories",
            "scenes / scene_instances / scene_annotations",
            "all other business tables",
        ],
    }
    (out_dir / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )
    src.close()

    print(json.dumps({"out": str(out_dir), "counts": counts, "summary_rows": summary_rows}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
