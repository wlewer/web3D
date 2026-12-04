#!/usr/bin/env python3
"""Inspect one training run: provenance, metrics, artifacts, verdict/next action."""
from __future__ import annotations

import argparse
import json
import sqlite3
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("uid")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()
    sys.path.insert(0, str(ROOT / "backend"))
    from app.services.training_verdict import assess_training_result

    con = sqlite3.connect(ROOT / "backend" / "web3d.db")
    con.row_factory = sqlite3.Row
    r = con.execute(
        "select r.*, s.manifest_json, s.frame_count, s.model_key, p.model_name "
        "from dev_model_runs r left join orbit_capture_sessions s on s.id=r.capture_session_id "
        "left join orbit_capture_profiles p on p.id=s.profile_id where r.uid=?",
        (args.uid,),
    ).fetchone()
    if not r:
        print(f"run not found: {args.uid}")
        return 1
    meta_path = ROOT / "models" / "opensplat" / f"{args.uid}.meta.json"
    meta = {}
    if meta_path.is_file():
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
        except Exception:
            meta = {}
    try:
        manifest = json.loads(r["manifest_json"] or "{}")
    except Exception:
        manifest = {}
    try:
        gate = json.loads(r["gate_json"] or "{}")
    except Exception:
        gate = {}
    hold = meta.get("holdout_eval") or {}
    params = meta.get("params") or (meta.get("script_args") or {})
    tel = meta.get("telemetry") or {}
    seed = ((tel.get("data") or {}).get("seed") or {}).get("source") or ""
    elapsed = (tel.get("timing") or {}).get("elapsed_sec") or r["duration_sec"]
    cams = (meta.get("data") or {}).get("image_count") or manifest.get("cams") or 0
    iters = meta.get("final_step") or meta.get("iters") or params.get("iters") or 0
    has_ply = (ROOT / "models" / "opensplat" / f"{args.uid}.ply").is_file()
    verdict = assess_training_result(
        status=str(r["status"] or ""),
        cams=int(cams or 0),
        iters=int(iters or 0),
        psnr=hold.get("psnr"),
        ssim=hold.get("ssim"),
        has_ply=has_ply,
        has_meta=meta_path.is_file(),
        has_duration=elapsed is not None,
        has_seed=bool(seed),
        gate=gate,
    )
    doc = {
        "uid": args.uid,
        "model": r["model_name"] or r["model_key"],
        "version": manifest.get("version"),
        "note": manifest.get("note"),
        "capture_session": r["capture_session_id"],
        "import_uid": r["import_uid"],
        "cams": cams,
        "iters": iters,
        "seed": seed,
        "duration_sec": elapsed,
        "status": r["status"],
        "gate": r["gate_status"],
        "psnr": hold.get("psnr"),
        "ssim": hold.get("ssim"),
        "psnr_full": hold.get("psnr_full"),
        "ssim_full": hold.get("ssim_full"),
        "holdout_image": hold.get("holdout_image"),
        "render": f"{hold.get('render_width')}x{hold.get('render_height')}" if hold.get("render_width") else None,
        "gaussians": r["gaussians"],
        "ply": has_ply,
        "meta": meta_path.is_file(),
        "verdict": verdict["verdict"],
        "verdict_label": verdict["label"],
        "reasons": verdict["reasons"],
        "missing": verdict["missing"],
        "next_actions": verdict["next_actions"],
    }
    if args.json:
        print(json.dumps(doc, ensure_ascii=False, indent=2))
    else:
        print(f"{args.uid}  {doc['model']}  {doc['version'] or ''} {doc['note'] or ''}")
        print(f"  status={doc['status']} gate={doc['gate']} cams={doc['cams']} iters={doc['iters']} seed={seed or '—'} duration={elapsed or '—'}s")
        print(f"  PSNR={doc['psnr']} SSIM={doc['ssim']} full={doc['psnr_full']}/{doc['ssim_full']} gauss={doc['gaussians']}")
        print(f"  => {verdict['label']}: {'; '.join(verdict['reasons'])}")
        for a in verdict["next_actions"]:
            print(f"  next: {a}")
        if verdict["missing"]:
            print(f"  missing: {', '.join(verdict['missing'])}")
    con.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
