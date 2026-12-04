#!/usr/bin/env python3
"""Preflight QA for video frames before COLMAP/3DGS training.

Measured on the 107-frame Dragon set: unregistered frames had 167-533 SIFT
features, registered frames had a 1645 median. Default thresholds reject <600
and warn <1000, catching every unregistered frame before a long training run.

Scope: real video frames only. Synthetic rig renders measured 187-300 SIFT and
MUST NOT be passed through these thresholds (they would all be rejected).

Usage:
  python scripts/frame_qa.py --images path/to/frames [--reject-below 600] [--warn-below 1000]
Exit code 1 when any frame is rejected.
"""
import argparse
import json
import sys
from pathlib import Path

import cv2

EXTS = {".png", ".jpg", ".jpeg", ".webp"}


def sift_count(path: Path) -> int:
    img = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
    if img is None:
        return 0
    sift = cv2.SIFT_create(nfeatures=0, contrastThreshold=0.04, edgeThreshold=10, sigma=1.6)
    return len(sift.detect(img, None))


def verdict(count: int, reject_below: int, warn_below: int) -> str:
    if count < reject_below:
        return "reject"
    if count < warn_below:
        return "warn"
    return "ok"


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--images", required=True)
    ap.add_argument("--reject-below", type=int, default=600)
    ap.add_argument("--warn-below", type=int, default=1000)
    ap.add_argument("--json", default="")
    args = ap.parse_args()
    root = Path(args.images)
    if not root.is_dir():
        raise SystemExit(f"图片目录不存在: {root}")
    rows = []
    for path in sorted(p for p in root.iterdir() if p.suffix.lower() in EXTS):
        count = sift_count(path)
        rows.append({"name": path.name, "sift": count,
                     "verdict": verdict(count, args.reject_below, args.warn_below)})
    summary = {
        "total": len(rows),
        "reject": sum(1 for r in rows if r["verdict"] == "reject"),
        "warn": sum(1 for r in rows if r["verdict"] == "warn"),
        "ok": sum(1 for r in rows if r["verdict"] == "ok"),
        "reject_below": args.reject_below,
        "warn_below": args.warn_below,
    }
    print(json.dumps({"summary": summary, "frames": rows}, ensure_ascii=False))
    if args.json:
        Path(args.json).write_text(json.dumps({"summary": summary, "frames": rows},
                                              ensure_ascii=False, indent=2), encoding="utf-8")
    return 1 if summary["reject"] else 0


if __name__ == "__main__":
    sys.exit(main())
