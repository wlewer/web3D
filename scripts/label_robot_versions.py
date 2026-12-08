#!/usr/bin/env python3
"""Stamp a version tag into orbit capture manifests without touching other fields."""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default=str(ROOT / "backend" / "web3d.db"))
    ap.add_argument("--model", default="RobotExpressive")
    ap.add_argument("--version", required=True)
    ap.add_argument("--before", default="", help="only sessions created before this date")
    ap.add_argument("--action-pack", action="store_true", help="only stamp 24v sessions whose note starts with an action name")
    ap.add_argument("--other-version", default="", help="version for non-action/test sessions (e.g. V0)")
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()

    con = sqlite3.connect(args.db)
    con.row_factory = sqlite3.Row
    sql = "select id, import_uid, frame_count, manifest_json, created_at from orbit_capture_sessions where model_key like ?"
    params: list = [f"%{args.model}%"]
    if args.before:
        sql += " and date(created_at) < date(?)"
        params.append(args.before)
    rows = con.execute(sql, params).fetchall()
    actions = {"Dance", "Death", "Idle", "Jump", "No", "Punch", "Running", "Sitting", "Standing"}
    backup = []
    changed = []
    for row in rows:
        try:
            manifest = json.loads(row["manifest_json"] or "{}")
        except Exception:
            continue
        if manifest.get("version"):
            continue
        note = (manifest.get("note") or "").strip()
        is_action = note.split(" ")[0] in actions and row["frame_count"] == 24
        if args.action_pack and not is_action:
            if not args.other_version:
                continue
            target = args.other_version
        else:
            target = args.version
        backup.append({"id": row["id"], "import_uid": row["import_uid"], "manifest_json": row["manifest_json"]})
        manifest["version"] = target
        changed.append((json.dumps(manifest, ensure_ascii=False, separators=(",", ":")), row["id"]))
    out = ROOT / "models" / "opensplat" / "_audit" / f"robot_{args.version.lower()}_manifest_backup.json"
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(backup, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({"model": args.model, "candidates": len(rows), "changed": len(changed),
                      "backup": str(out), "apply": args.apply}, ensure_ascii=False))
    if args.apply and changed:
        con.executemany("update orbit_capture_sessions set manifest_json=? where id=?", changed)
        con.commit()
        print(f"updated {len(changed)} sessions -> {args.version}")
    con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
