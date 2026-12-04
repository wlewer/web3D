#!/usr/bin/env python3
"""Evaluate a native CPU render: PSNR/SSIM + subject sharpness.

Usage:
  python scripts/eval_cpu_render.py --render out.png --gt cam_24.png \
      --mask cam_24_mask.png --out result.json

Reuses vendors/openSplat/eval_holdout.py metric definitions (same v2-mask schema)
and adds Laplacian variance on the subject crop (legs/torso bands).
"""
import argparse
import json
import sys
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "vendors" / "openSplat"))
import eval_holdout as eh  # noqa: E402


def _laplacian_var(gray: np.ndarray, y0: float = 0.0, y1: float = 1.0) -> float:
    h = gray.shape[0]
    band = gray[int(h * y0):int(h * y1), :].astype(np.float32)
    k = np.array([[0, 1, 0], [1, -4, 1], [0, 1, 0]], dtype=np.float32)
    out = np.zeros_like(band)
    bh, bw = band.shape
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            w = k[dy + 1, dx + 1]
            if w:
                out[1:-1, 1:-1] += w * band[1 + dy:bh - 1 + dy, 1 + dx:bw - 1 + dx]
    return round(float(out.var()), 2)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--render", required=True)
    ap.add_argument("--gt", required=True)
    ap.add_argument("--mask", default="")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()

    render_raw = eh._load_rgb(args.render)
    gt = eh._load_rgb(args.gt)
    render_w, render_h = int(render_raw.shape[1]), int(render_raw.shape[0])
    render = eh._resize_like(gt, render_raw)
    psnr_full = eh._psnr(render, gt)
    ssim_full = eh._ssim(eh._gray(render), eh._gray(gt))
    mask = eh._load_mask(args.mask, gt.shape[:2]) if args.mask else None
    region = "full"
    psnr, ssim = psnr_full, ssim_full
    if mask is not None and mask.mean() >= 0.01:
        region = "subject"
        psnr = eh._psnr(render[mask], gt[mask])
        ssim = eh._ssim(eh._gray(render[mask]), eh._gray(gt[mask]))

    sharp = {}
    if mask is not None and mask.any():
        ys, xs = np.where(mask)
        pad = 60
        box = (max(0, xs.min() - pad), max(0, ys.min() - pad),
               min(gt.shape[1], xs.max() + pad), min(gt.shape[0], ys.max() + pad))
        def crop(im):
            arr = im * 255.0 if float(im.max()) <= 1.5 else im
            p = Image.fromarray(np.clip(arr, 0, 255).astype(np.uint8)).crop(box).resize((640, 640), Image.LANCZOS)
            return np.asarray(p).astype(np.float32).mean(2)
        sharp = {
            "render_legs": _laplacian_var(crop(render), 0.55, 1.0),
            "render_torso": _laplacian_var(crop(render), 0.10, 0.50),
            "gt_legs": _laplacian_var(crop(gt), 0.55, 1.0),
            "gt_torso": _laplacian_var(crop(gt), 0.10, 0.50),
        }

    result = {
        "schema": "web3d-cpu-render-eval/v1",
        "status": "ok",
        "holdout_image": Path(args.gt).name,
        "psnr": round(psnr, 2),
        "ssim": round(ssim, 4),
        "psnr_full": round(psnr_full, 2),
        "ssim_full": round(ssim_full, 4),
        "metric_region": region,
        "mask_coverage": round(float(mask.mean()), 4) if mask is not None else None,
        "render_width": render_w,
        "render_height": render_h,
        "gt_width": int(gt.shape[1]),
        "gt_height": int(gt.shape[0]),
        "sharpness": sharp,
        "metric_version": "numpy-global-ssim/psnr-v2-mask+cpu-sharpness",
    }
    Path(args.out).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(result, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
