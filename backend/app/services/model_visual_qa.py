"""Model visual QA on the held-out view.

Reuses established metrics instead of inventing new ones:
- image quality: PSNR / SSIM / MS-SSIM (supplied by eval_holdout, same holdout view)
- silhouette completeness: IoU and coverage ratio against the GT subject mask
- floaters: isolated rendered components (same idea as 3DGS opacity/SOR clean-up)
- scale: PLY bbox reported by the caller; 3DGS PLYs are in arbitrary model units

Ground-truth 3D geometry is not available for real captures, so Chamfer /
F-score (the standard geometry completeness metrics) cannot be computed here.
Silhouette IoU is the image-space proxy used by this module and is labelled as
such. Sharpness (Laplacian variance) is reported for tracking only: it is not
used as a pass/fail gate because renderer softness is not comparable to GT
edges without a calibrated reference.
"""
from __future__ import annotations

from pathlib import Path
from typing import Optional

import numpy as np
from PIL import Image, ImageDraw

try:
    from scipy import ndimage
except Exception:  # pragma: no cover - scipy is present in the runtime image
    ndimage = None

RENDER_BG_LUMA = 6
FLOATER_MIN_PX = 20
FLOATER_MIN_FRAC = 0.005


def _lap_var(gray: np.ndarray) -> float:
    if gray.shape[0] < 3 or gray.shape[1] < 3:
        return 0.0
    g = gray.astype(np.float32)
    out = np.zeros(g.shape, dtype=np.float32)
    out[1:-1, 1:-1] = (
        g[:-2, 1:-1] + g[2:, 1:-1] + g[1:-1, :-2] + g[1:-1, 2:] - 4.0 * g[1:-1, 1:-1]
    )
    return round(float(out.var()), 2)


def _subject_mask(gt: Image.Image) -> tuple[Optional[np.ndarray], str]:
    """Return (mask, kind). alpha=真实遮罩，luma=黑底非黑，none=无法判定。"""
    if "A" in gt.getbands():
        a = np.asarray(gt.getchannel("A"))
        frac = float((a > 128).mean())
        if 0.001 < frac < 0.95:
            return a > 128, "alpha"
    lum = np.asarray(gt.convert("RGB")).max(axis=2)
    m = lum > RENDER_BG_LUMA
    frac = float(m.mean())
    if 0.001 < frac < 0.85:
        return m, "luma"
    return None, "none"


def _render_mask(render: Image.Image) -> tuple[np.ndarray, str]:
    if "A" in render.getbands():
        a = np.asarray(render.getchannel("A"))
        if 0.001 < float((a > 128).mean()) < 0.95:
            return a > 128, "alpha"
    return np.asarray(render.convert("RGB")).max(axis=2) > RENDER_BG_LUMA, "luma"


def _count_floaters(mask: np.ndarray) -> tuple[int, int]:
    if ndimage is None or not mask.any():
        return 0, 0
    lab, n = ndimage.label(mask)
    if n <= 1:
        return 0, n
    areas = ndimage.sum(mask, lab, range(1, n + 1))
    main = float(areas.max())
    cutoff = max(FLOATER_MIN_PX, main * FLOATER_MIN_FRAC)
    floaters = int(((areas >= cutoff) & (areas < main)).sum())
    return floaters, int(n)


def _compare_image(render: Image.Image, gt_small: Image.Image, out: Path) -> None:
    w, h = render.size
    canvas = Image.new("RGB", (w * 2 + 4, h + 22), (10, 12, 18))
    canvas.paste(render.convert("RGB"), (0, 22))
    gt_rgb = gt_small.convert("RGB")
    canvas.paste(gt_rgb, (w + 4, 22))
    draw = ImageDraw.Draw(canvas)
    draw.text((6, 4), "RENDER", fill=(255, 255, 255))
    draw.text((w + 10, 4), "GT", fill=(255, 255, 255))
    out.parent.mkdir(parents=True, exist_ok=True)
    canvas.save(out, format="PNG")


def analyze(
    render_path: Path,
    gt_path: Path,
    compare_out: Optional[Path] = None,
    psnr: Optional[float] = None,
    ssim: Optional[float] = None,
    ms_ssim: Optional[float] = None,
) -> dict:
    render = Image.open(render_path).convert("RGBA")
    gt = Image.open(gt_path).convert("RGBA")
    w, h = render.size
    gt_small = gt.resize((w, h), Image.LANCZOS)
    gt_mask, mask_kind = _subject_mask(gt_small)
    render_mask, render_kind = _render_mask(render)

    visual: dict = {
        "available": True,
        "mask_kind": mask_kind,
        "render_mask_kind": render_kind,
        "render_width": w,
        "render_height": h,
        "gt_width": gt.width,
        "gt_height": gt.height,
        "coverage_gt": None,
        "coverage_render": round(float(render_mask.mean()), 4),
        "coverage_ratio": None,
        "silhouette_iou": None,
        "floaters": None,
        "components": None,
        "sharpness_render": None,
        "sharpness_gt": None,
        "sharpness_ratio": None,
    }

    if gt_mask is not None:
        inter = int((render_mask & gt_mask).sum())
        union = int((render_mask | gt_mask).sum())
        visual["coverage_gt"] = round(float(gt_mask.mean()), 4)
        visual["coverage_ratio"] = round(float(render_mask.mean()) / max(1e-6, float(gt_mask.mean())), 2)
        visual["silhouette_iou"] = round(inter / max(1, union), 3)
        floaters, comps = _count_floaters(render_mask)
        visual["floaters"] = floaters
        visual["components"] = comps

        ys, xs = np.where(gt_mask)
        pad = 20
        y0, y1 = max(0, ys.min() - pad), min(h, ys.max() + pad + 1)
        x0, x1 = max(0, xs.min() - pad), min(w, xs.max() + pad + 1)
        r_gray = np.asarray(render.convert("RGB")).astype(np.float32).mean(2)[y0:y1, x0:x1]
        g_gray = np.asarray(gt_small.convert("RGB")).astype(np.float32).mean(2)[y0:y1, x0:x1]
        sr, sg = _lap_var(r_gray), _lap_var(g_gray)
        visual["sharpness_render"] = sr
        visual["sharpness_gt"] = sg
        visual["sharpness_ratio"] = round(sr / max(1e-6, sg), 2) if sg > 0 else None

    visual["psnr"] = psnr
    visual["ssim"] = ssim
    visual["ms_ssim"] = ms_ssim
    visual["clarity_grade"] = _clarity_grade(psnr, ssim)
    visual["visual_grade"] = _visual_grade(visual)
    visual["visual_label"] = {
        "good": "轮廓完整",
        "partial": "部分缺失",
        "fragmented": "有游离碎片",
        "missing": "有明显缺块",
        "unknown": "无视觉证据",
    }[visual["visual_grade"]]
    visual["clarity_label"] = {
        "good": "清晰度达标",
        "soft": "清晰度偏软",
        "low": "清晰度偏低",
        "unknown": "无清晰度指标",
    }[visual["clarity_grade"]]

    if compare_out is not None:
        try:
            _compare_image(render, gt_small, compare_out)
        except Exception:
            visual["compare_error"] = True
    return visual


def _clarity_grade(psnr: Optional[float], ssim: Optional[float]) -> str:
    if psnr is None and ssim is None:
        return "unknown"
    if (psnr is None or psnr >= 27) and (ssim is None or ssim >= 0.93):
        return "good"
    if (psnr is None or psnr >= 25) and (ssim is None or ssim >= 0.90):
        return "soft"
    return "low"


def _visual_grade(v: dict) -> str:
    if v.get("silhouette_iou") is None:
        return "unknown"
    iou = float(v["silhouette_iou"])
    ratio = v.get("coverage_ratio")
    if iou < 0.45 or (ratio is not None and ratio < 0.5):
        return "missing"
    if (v.get("floaters") or 0) > 0:
        return "fragmented"
    if iou >= 0.7 and (ratio is None or 0.75 <= ratio <= 1.35):
        return "good"
    return "partial"
