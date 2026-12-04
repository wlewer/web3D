#!/usr/bin/env python3
"""Train a per-moment 3DGS sequence serially, validating each run before the next."""
from __future__ import annotations

import argparse
import json
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path


def validate_meta(meta: dict, min_psnr: float, min_ssim: float) -> tuple[bool, str]:
    holdout = meta.get("holdout_eval") or {}
    psnr = holdout.get("psnr")
    ssim = holdout.get("ssim")
    if psnr is None or float(psnr) < min_psnr:
        return False, f"psnr={psnr} < {min_psnr}"
    if ssim is None or float(ssim) < min_ssim:
        return False, f"ssim={ssim} < {min_ssim}"
    if not meta.get("provenance_complete"):
        return False, "provenance_complete=false"
    return True, "ok"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--queue", required=True, help="JSON list of {moment, import_uid}")
    ap.add_argument("--root", required=True, help="training worktree root")
    ap.add_argument("--out-dir", required=True)
    ap.add_argument("--status-dir", required=True)
    ap.add_argument("--iters", type=int, default=1000)
    ap.add_argument("--res", type=int, default=960)
    ap.add_argument("--densify-until", type=int, default=800)
    ap.add_argument("--min-psnr", type=float, default=27.0)
    ap.add_argument("--min-ssim", type=float, default=0.93)
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--dry-run", action="store_true")
    args = ap.parse_args()

    root = Path(args.root).resolve()
    out_dir = Path(args.out_dir).resolve()
    status_dir = Path(args.status_dir).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)
    status_dir.mkdir(parents=True, exist_ok=True)
    queue = json.loads(Path(args.queue).read_text(encoding="utf-8"))
    queue = sorted(queue, key=lambda item: int(item["moment"]))
    if args.limit:
        queue = queue[: args.limit]
    status_path = status_dir / "queue.jsonl"
    trainer = root / "scripts" / "train_cpu_from_import.py"

    for item in queue:
        moment = int(item["moment"])
        uid = item["import_uid"]
        out = out_dir / f"m{moment:03d}.ply"
        meta_path = out.with_suffix(".meta.json")
        if meta_path.is_file():
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            ok, reason = validate_meta(meta, args.min_psnr, args.min_ssim)
            if ok:
                print(f"m{moment:03d} skip: existing pass")
                continue
            print(f"m{moment:03d} existing invalid: {reason}; stop")
            return 1
        if args.dry_run:
            print(f"m{moment:03d} {uid} -> {out}")
            continue
        started = time.time()
        log_path = status_dir / f"m{moment:03d}.log"
        with open(log_path, "w", encoding="utf-8", newline="\n") as log:
            result = subprocess.run(
                [sys.executable, str(trainer), uid, "--iters", str(args.iters),
                 "--res", str(args.res), "--densify-until", str(args.densify_until),
                 "--out", str(out)],
                cwd=str(root), stdout=log, stderr=subprocess.STDOUT,
            )
        record = {"moment": moment, "import_uid": uid, "at": datetime.now(timezone.utc).isoformat(),
                  "seconds": round(time.time() - started, 1), "exit": result.returncode}
        if result.returncode != 0 or not meta_path.is_file():
            record.update({"ok": False, "reason": f"trainer exit={result.returncode}"})
        else:
            meta = json.loads(meta_path.read_text(encoding="utf-8"))
            ok, reason = validate_meta(meta, args.min_psnr, args.min_ssim)
            holdout = meta.get("holdout_eval") or {}
            record.update({"ok": ok, "reason": reason, "psnr": holdout.get("psnr"),
                           "ssim": holdout.get("ssim"),
                           "vertices": (meta.get("quality") or {}).get("vertices"),
                           "provenance_complete": bool(meta.get("provenance_complete"))})
        with open(status_path, "a", encoding="utf-8", newline="\n") as handle:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")
        print(json.dumps(record, ensure_ascii=False))
        if not record.get("ok"):
            return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
