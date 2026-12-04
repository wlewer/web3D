#!/usr/bin/env python3
"""Audit recording -> training provenance and parameter cohorts.

Usage:
  python scripts/audit_training_provenance.py
  python scripts/audit_training_provenance.py --meta-dir models/opensplat --db data/closedloop/2026-12-04/web3d_closedloop.db
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import sqlite3
import statistics
from collections import Counter, defaultdict
from pathlib import Path

try:
    from provenance_contract import duration_matches_moments
except ImportError:
    from scripts.provenance_contract import duration_matches_moments

REQUIRED_META = (
    "capture_session_id", "import_uid", "image_count", "views", "mask_count",
    "seed", "iters", "densify_until", "resolution", "holdout_psnr",
    "holdout_ssim", "render_resolution", "gt_resolution",
)
REQUIRED_SESSION = ("cams", "fps", "duration_sec", "moments", "resolution", "has_alpha_mask", "segment_index")


def _meta_record(path: Path) -> dict:
    d = json.loads(path.read_text(encoding="utf-8"))
    telem = d.get("telemetry") or {}
    data = telem.get("data") or {}
    env = telem.get("env") or {}
    args = env.get("script_args") or {}
    hold = d.get("holdout_eval") or {}
    seed = data.get("seed") if isinstance(data.get("seed"), dict) else {}
    prov = d.get("provenance") or {}
    return {
        "uid": d.get("uid") or path.name.replace(".meta.json", ""),
        "prov": prov,
        "provenance_complete": bool(d.get("provenance_complete")),
        "temporal_sequence": bool(d.get("temporal_sequence")),
        "capture_session_id": d.get("capture_session_id"),
        "import_uid": d.get("import_uid"),
        "image_count": d.get("image_count"),
        "views": data.get("views") or getattr(seed, "get", lambda _k: None)("cameras_used"),
        "mask_count": data.get("mask_count"),
        "seed": seed.get("source") or args.get("seed"),
        "seed_points": seed.get("points"),
        "iters": args.get("iters") or d.get("train_iters") or d.get("iters"),
        "densify_until": args.get("densify_until"),
        "resolution": data.get("resolution"),
        "holdout_psnr": hold.get("psnr"),
        "holdout_ssim": hold.get("ssim"),
        "render_resolution": [hold.get("render_width"), hold.get("render_height")],
        "gt_resolution": [hold.get("gt_width"), hold.get("gt_height")],
        "render_scale": (hold.get("render_width") or 0) / (hold.get("gt_width") or 1),
        "rel_outliers": (d.get("quality") or {}).get("rel_outliers"),
        "raw": d,
    }


def _sessions(db_path: str) -> dict:
    if not db_path or not os.path.isfile(db_path):
        return {}
    db = sqlite3.connect(db_path)
    out = {}
    for import_uid, manifest in db.execute("select import_uid, manifest_json from orbit_capture_sessions"):
        try:
            m = json.loads(manifest or "{}")
        except Exception:
            m = {}
        out[import_uid] = m
    return out


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--meta-dir", default="models/opensplat")
    ap.add_argument("--db", default="data/closedloop/2026-12-04/web3d_closedloop.db")
    ap.add_argument("--json", default="")
    args = ap.parse_args()

    metas = [_meta_record(Path(p)) for p in glob.glob(os.path.join(args.meta_dir, "*.meta.json"))]
    sessions = _sessions(args.db)
    for m in metas:
        s = sessions.get(m["import_uid"] or "") or {}
        prov = m.get("prov") or {}
        m["session"] = {
            "cams": s.get("cams") or s.get("trainCams") or prov.get("cams"),
            "fps": s.get("fps") or prov.get("fps"),
            "duration_sec": s.get("duration_sec") or s.get("duration") or prov.get("duration_sec"),
            "moments": s.get("moments") or prov.get("moments"),
            "resolution": s.get("resolution") or prov.get("resolution"),
            "has_alpha_mask": s.get("has_alpha_mask") if s.get("has_alpha_mask") is not None else prov.get("has_alpha_mask"),
            "segment_index": s.get("segment_index") or prov.get("segment_index"),
            "clip": s.get("clip") or prov.get("clip"),
            "moment": s.get("moment") or prov.get("moment"),
        }

    def group(keyfn, label):
        g = defaultdict(list)
        for m in metas:
            if m["holdout_psnr"] is None:
                continue
            g[str(keyfn(m))].append(float(m["holdout_psnr"]))
        print(f"\n[{label}]")
        for k, v in sorted(g.items()):
            if len(v) >= 2:
                print(f"  {k}: n={len(v)} med={statistics.median(v):.2f} min={min(v):.2f} max={max(v):.2f}")

    print(f"meta files: {len(metas)}; with PSNR: {sum(1 for m in metas if m['holdout_psnr'] is not None)}")
    print(f"sessions in DB: {len(sessions)}")
    print("\n[missing training-meta fields]")
    for key in REQUIRED_META:
        miss = sum(1 for m in metas if m.get(key) in (None, "", [], [None, None]))
        print(f"  {key}: missing {miss}/{len(metas)}")
    print("\n[missing capture-session fields (joined by import_uid)]")
    for key in REQUIRED_SESSION:
        miss = sum(1 for m in metas if (m["session"] or {}).get(key) in (None, ""))
        print(f"  {key}: missing {miss}/{len(metas)}")

    group(lambda m: m["views"], "views")
    group(lambda m: m["iters"], "iters")
    group(lambda m: m["seed"], "seed")
    group(lambda m: m["densify_until"], "densify_until")

    mismatch = [m for m in metas if m["render_scale"] and abs(m["render_scale"] - 1.0) > 0.01]
    mask_bad = [m for m in metas if m["mask_count"] is not None and m["views"] and m["mask_count"] != m["views"]]
    low = [m for m in metas if m["holdout_psnr"] is not None and float(m["holdout_psnr"]) < 25]
    duration_checked = [
        m for m in metas
        if (m["session"] or {}).get("fps") and (m["session"] or {}).get("moments")
        and (m["session"] or {}).get("duration_sec")
    ]
    duration_bad = [
        m for m in duration_checked
        if not duration_matches_moments(
            m["session"]["fps"], m["session"]["moments"], m["session"]["duration_sec"]
        )
    ]
    temporal_bad = [
        m for m in metas
        if m["temporal_sequence"] and int((m["session"] or {}).get("moments") or 0) <= 1
    ]
    print("\n[flags]")
    print(f"  holdout render/GT resolution mismatch: {len(mismatch)}/{len(metas)}")
    print(f"  capture duration != moments/fps: {len(duration_bad)}/{len(duration_checked)} joined sessions")
    print(f"  temporal_sequence on single/unknown moment: {len(temporal_bad)}/{len(metas)}")
    print(f"  mask_count != views: {len(mask_bad)}/{len(metas)}")
    print(f"  PSNR < 25: {len(low)}/{len(metas)}")
    print(f"  provenance_complete: {sum(1 for m in metas if m['provenance_complete'])}/{len(metas)}")
    print(f"  temporal_sequence: {sum(1 for m in metas if m['temporal_sequence'])}/{len(metas)}")
    print("  true 4D canonical/time fields: 0 (current runs are static 3DGS slices)")

    result = {
        "meta_files": len(metas),
        "sessions": len(sessions),
        "missing_meta": {k: sum(1 for m in metas if m.get(k) in (None, "", [], [None, None])) for k in REQUIRED_META},
        "missing_session": {k: sum(1 for m in metas if (m["session"] or {}).get(k) in (None, "")) for k in REQUIRED_SESSION},
        "holdout_resolution_mismatch": len(mismatch),
        "duration_moments_mismatch": len(duration_bad),
        "duration_checked": len(duration_checked),
        "temporal_on_single_moment": len(temporal_bad),
        "mask_mismatch": len(mask_bad),
        "low_psnr": len(low),
        "provenance_complete": sum(1 for m in metas if m["provenance_complete"]),
        "temporal_sequence": sum(1 for m in metas if m["temporal_sequence"]),
        "true_4d_fields": 0,
    }
    if args.json:
        Path(args.json).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\njson written: {args.json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
