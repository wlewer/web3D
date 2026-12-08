#!/usr/bin/env python3
"""Group archived training runs by config hash and report stability metrics.

Usage:
  python scripts/training_stability.py [--db backend/web3d.db] [--min-n 2] [--json out.json]
"""
import argparse
import json
import sqlite3
import statistics
from collections import defaultdict
from pathlib import Path

METRICS = {
    "psnr": ("holdout_eval", "psnr"),
    "ssim": ("holdout_eval", "ssim"),
    "gaussians": ("quality", "vertices"),
    "rel_outliers": ("quality", "rel_outliers"),
    "d50": ("quality", "d50"),
}


def _dig(snapshot: dict, section: str, key: str):
    part = snapshot.get(section) if isinstance(snapshot, dict) else None
    if not isinstance(part, dict):
        return None
    value = part.get(key)
    try:
        return float(value) if value is not None else None
    except (TypeError, ValueError):
        return None


def load_runs(db_path: str) -> list[dict]:
    con = sqlite3.connect(db_path)
    con.row_factory = sqlite3.Row
    rows = con.execute(
        "select uid, config_hash, import_uid, artifact_sha256, duration_sec, snapshot_json from dev_model_runs"
    ).fetchall()
    con.close()
    out = []
    for row in rows:
        if not row["config_hash"]:
            continue
        try:
            snapshot = json.loads(row["snapshot_json"] or "{}")
        except (TypeError, ValueError):
            snapshot = {}
        item = {"uid": row["uid"], "config_hash": row["config_hash"],
                "import_uid": row["import_uid"] or "",
                "artifact_sha256": row["artifact_sha256"] or "",
                "duration_sec": row["duration_sec"]}
        for name, (section, key) in METRICS.items():
            item[name] = _dig(snapshot, section, key)
        params = snapshot.get("params") or {}
        item["iters"] = params.get("final_step") or params.get("iters")
        item["source"] = params.get("source")
        out.append(item)
    return out


def summarize(runs: list[dict], min_n: int) -> list[dict]:
    groups = defaultdict(list)
    for run in runs:
        groups[(run["config_hash"], run["import_uid"] or run["artifact_sha256"])].append(run)
    report = []
    for (cfg, input_id), items in groups.items():
        valid = {m: [r[m] for r in items if r[m] is not None] for m in METRICS}
        if max((len(v) for v in valid.values()), default=0) < min_n:
            continue
        metrics = {}
        for name, values in valid.items():
            if not values:
                continue
            metrics[name] = {
                "n": len(values),
                "mean": round(statistics.mean(values), 4),
                "sd": round(statistics.pstdev(values), 4),
                "min": round(min(values), 4),
                "max": round(max(values), 4),
                "range": round(max(values) - min(values), 4),
            }
        durs = [r["duration_sec"] for r in items if r["duration_sec"]]
        if len(durs) >= min_n:
            metrics["duration_sec"] = {
                "n": len(durs), "mean": round(statistics.mean(durs), 1),
                "sd": round(statistics.pstdev(durs), 1),
                "min": min(durs), "max": max(durs),
                "range": max(durs) - min(durs),
            }
        report.append({
            "config_hash": cfg,
            "input_id": input_id,
            "source": items[0].get("source"),
            "iters": items[0].get("iters"),
            "runs": [r["uid"] for r in items],
            "metrics": metrics,
        })
    report.sort(key=lambda x: (x.get("source") or "", x.get("iters") or 0))
    return report


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--db", default="backend/web3d.db")
    ap.add_argument("--min-n", type=int, default=2)
    ap.add_argument("--json", default="")
    args = ap.parse_args()
    if not Path(args.db).is_file():
        raise SystemExit(f"DB 不存在: {args.db}")
    report = summarize(load_runs(args.db), max(2, args.min_n))
    for group in report:
        print(f"config {group['config_hash'][:16]} input={group['input_id'][:16]} source={group['source']} iters={group['iters']} "
              f"n={len(group['runs'])}")
        for name, stat in group["metrics"].items():
            print(f"  {name:14} mean={stat['mean']} sd={stat['sd']} range={stat['range']} n={stat['n']}")
    if args.json:
        Path(args.json).write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"json -> {args.json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
