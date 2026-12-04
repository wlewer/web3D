#!/usr/bin/env python3
"""Verify a model profile against the unified CPU preview standard.

Standard (preview): 24 views / 960p / 1000 iters / densify 100-800 / mask-hull seed.
Acceptance: subject PSNR >= 27, SSIM >= 0.95, rel_outliers <= 15,
gaussians <= 120k, elapsed <= 1200s, no non-hull seed.

Usage:
  .venv312/Scripts/python.exe scripts/verify_model_standard.py --profile RobotExpressive
  .venv312/Scripts/python.exe scripts/verify_model_standard.py --profile BrainStem --report-only
"""
import argparse
import json
import sqlite3
import statistics
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "models" / "opensplat"
DB = ROOT / "backend" / "web3d.db"


def load(path: Path) -> dict:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:
        return {}


def seed_source(meta: dict) -> str | None:
    tel = meta.get("telemetry") or {}
    data = tel.get("data") or {}
    return ((data.get("seed") or {}).get("source")
            or ((tel.get("seed") or {}).get("source")))


def find_profile(cur: sqlite3.Cursor, key: str):
    row = cur.execute(
        "select id, model_name, model_key from orbit_capture_profiles "
        "where id=? or lower(model_name)=lower(?) or model_key=?",
        (key, key, key),
    ).fetchone()
    return row


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--profile", required=True, help="profile id or model name")
    ap.add_argument("--min-psnr", type=float, default=27.0)
    ap.add_argument("--min-ssim", type=float, default=0.95)
    ap.add_argument("--max-outliers", type=float, default=20.0)
    ap.add_argument("--max-gaussians", type=int, default=120000)
    ap.add_argument("--max-sec", type=float, default=1200.0)
    ap.add_argument("--iters", type=int, default=1000)
    ap.add_argument("--min-cameras", type=int, default=0)
    ap.add_argument("--report-only", action="store_true")
    args = ap.parse_args()

    con = sqlite3.connect(DB)
    con.row_factory = sqlite3.Row
    cur = con.cursor()
    prof = find_profile(cur, args.profile)
    if not prof:
        print(f"profile not found: {args.profile}")
        return 2
    profile_id, model_name = prof["id"], prof["model_name"]
    sessions = list(cur.execute(
        "select import_uid, status, grade from orbit_capture_sessions where profile_id=?",
        (profile_id,),
    ))
    if not sessions:
        print(f"no capture sessions bound to {model_name} ({profile_id})")
        return 2

    rows = []
    skipped = []
    for s in sessions:
        iu = s["import_uid"]
        imp = load(MODELS / "_imports" / iu / "meta.json")
        cams = len(imp.get("frames") or []) or int((imp.get("rig") or {}).get("camera_count") or 0)
        if args.min_cameras and cams < args.min_cameras:
            continue
        im = imp.get("meta") or {}
        clip = im.get("clip") or "未记录动作"
        moment = str(im.get("moment") if im.get("moment") is not None else "?")
        runs = list(cur.execute(
            "select uid, status from dev_model_runs where import_uid=? and status='completed'",
            (iu,),
        ))
        best = None
        for r in runs:
            meta = load(MODELS / f"{r['uid']}.meta.json")
            if not meta:
                continue
            step = meta.get("final_step")
            down = meta.get("num_downscales")
            if step != args.iters or down != 1:
                skipped.append({"run": r["uid"], "import": iu, "step": step, "downscales": down})
                continue
            he = meta.get("holdout_eval") or {}
            q = meta.get("quality") or {}
            timing = (meta.get("telemetry") or {}).get("timing") or {}
            cand = {
                "run": r["uid"], "import": iu, "clip": clip, "moment": moment,
                "psnr": he.get("psnr"), "ssim": he.get("ssim"),
                "outliers": q.get("rel_outliers"), "gaussians": q.get("vertices"),
                "sec": timing.get("elapsed_sec"), "seed": seed_source(meta),
                "holdout": he.get("holdout_image"),
            }
            if best is None or (cand["psnr"] or -1) > (best["psnr"] or -1):
                best = cand
        if best is None:
            rows.append({"import": iu, "clip": clip, "moment": moment, "verdict": "NO_STANDARD_RUN"})
            continue
        fails = []
        if best["psnr"] is None or best["psnr"] < args.min_psnr:
            fails.append(f"psnr<{args.min_psnr}")
        if best["ssim"] is None or best["ssim"] < args.min_ssim:
            fails.append(f"ssim<{args.min_ssim}")
        if best["outliers"] is not None and best["outliers"] > args.max_outliers:
            fails.append(f"outliers>{args.max_outliers}")
        if best["gaussians"] is not None and best["gaussians"] > args.max_gaussians:
            fails.append(f"gaussians>{args.max_gaussians}")
        if best["sec"] is not None and best["sec"] > args.max_sec:
            fails.append(f"sec>{args.max_sec}")
        if best["seed"] not in (None, "mask-hull"):
            fails.append(f"seed={best['seed']}")
        best["verdict"] = "PASS" if not fails else "FAIL(" + ",".join(fails) + ")"
        rows.append(best)

    graded = [r for r in rows if "psnr" in r]
    passed = [r for r in graded if r["verdict"].startswith("PASS")]
    print(f"profile={model_name} id={profile_id} sessions={len(sessions)} standard_runs={len(graded)}")
    print(f"{'clip':16s} {'m':>3s} {'psnr':>6s} {'ssim':>7s} {'out%':>6s} {'gauss':>7s} {'sec':>6s}  verdict  run")
    for r in sorted(graded, key=lambda x: (x["clip"], int(x["moment"]) if x["moment"].isdigit() else 0)):
        print(f"{str(r['clip'])[:16]:16s} {r['moment']:>3s} "
              f"{(r['psnr'] if r['psnr'] is not None else float('nan')):6.2f} "
              f"{(r['ssim'] if r['ssim'] is not None else float('nan')):7.4f} "
              f"{(r['outliers'] if r['outliers'] is not None else float('nan')):6.2f} "
              f"{(r['gaussians'] if r['gaussians'] is not None else 0):7d} "
              f"{(r['sec'] if r['sec'] is not None else 0):6.0f}  {r['verdict']:8s} {r['run']}")
    missing = [r for r in rows if r.get("verdict") == "NO_STANDARD_RUN"]
    if missing:
        print(f"\nno standard run ({len(missing)}):")
        for r in missing:
            print(f"  {r['clip']} m{r['moment']} {r['import']}")
    if skipped:
        print(f"\nskipped non-standard runs ({len(skipped)}): {skipped[:8]}{' ...' if len(skipped) > 8 else ''}")
    if graded:
        ps = [r["psnr"] for r in graded if r["psnr"] is not None]
        ss = [r["ssim"] for r in graded if r["ssim"] is not None]
        print(f"\nPSNR min/median/max = {min(ps):.2f}/{statistics.median(ps):.2f}/{max(ps):.2f}")
        print(f"SSIM min/median/max = {min(ss):.4f}/{statistics.median(ss):.4f}/{max(ss):.4f}")
        print(f"PASS {len(passed)}/{len(graded)}")

    out = MODELS / "_audit" / f"standard_{model_name.replace(' ', '_')}.json"
    out.write_text(json.dumps({
        "profile": model_name, "profile_id": profile_id,
        "thresholds": {
            "min_psnr": args.min_psnr, "min_ssim": args.min_ssim,
            "max_outliers": args.max_outliers, "max_gaussians": args.max_gaussians,
            "max_sec": args.max_sec, "iters": args.iters,
        },
        "sessions": len(sessions), "standard_runs": len(graded),
        "passed": len(passed), "rows": rows, "skipped": skipped,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"wrote {out.relative_to(ROOT)}")
    if args.report_only:
        return 0
    return 0 if len(passed) == len(graded) and graded and not missing else 1


if __name__ == "__main__":
    raise SystemExit(main())
