#!/usr/bin/env python3
"""Backfill dev_model_runs.duration_sec from snapshot telemetry (null-only)."""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default="backend/web3d.db")
    ap.add_argument("--apply", action="store_true")
    args = ap.parse_args()
    con = sqlite3.connect(args.db)
    con.row_factory = sqlite3.Row
    rows = con.execute(
        "select id,uid,duration_sec,snapshot_json from dev_model_runs where duration_sec is null"
    ).fetchall()
    updates = []
    for r in rows:
        try:
            snap = json.loads(r["snapshot_json"] or "{}")
            sec = ((snap.get("telemetry") or {}).get("timing") or {}).get("elapsed_sec")
        except Exception:
            sec = None
        if sec is not None:
            updates.append((round(float(sec)), r["id"], r["uid"]))
    print({"candidates": len(rows), "fillable": len(updates), "apply": args.apply})
    if args.apply and updates:
        con.executemany("update dev_model_runs set duration_sec=? where id=?", [(s, i) for s, i, _ in updates])
        con.commit()
        print("updated", len(updates))
    con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
