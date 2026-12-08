"""Mask 反投影「视觉外壳」种子点（纯 numpy/PIL）。

动机（2026-11-30 实测）：合成/录制渲染素材若用绑定姿态网格点做 3DGS 种子，
与动画时刻姿态错位，同素材同参数会在 300 步把主体 PSNR 从 23.63 拉到 12.97。
这里从每个机位的 mask 采样像素、沿视线在目标深度附近撒点，得到贴合主体的外壳种子。
"""
from __future__ import annotations

import math
from pathlib import Path

import numpy as np
from PIL import Image


def _basis(pos, target, up):
    z = np.asarray(target, dtype=np.float64) - np.asarray(pos, dtype=np.float64)
    z /= (np.linalg.norm(z) or 1.0)
    x = np.cross(z, np.asarray(up, dtype=np.float64))
    x /= (np.linalg.norm(x) or 1.0)
    y = np.cross(z, x)
    return x, y, z


def build_hull_points(images_dir: Path, masks_dir: Path, images: list[dict],
                      width: int = 1920, height: int = 1080, fov_deg: float = 50.0,
                      per_cam: int = 800, depth_jitter: float = 0.6, seed: int = 7) -> dict:
    """返回 {'xyz': [...], 'rgb': [...], 'source': 'mask-hull', 'per_cam': n}。"""
    rng = np.random.default_rng(seed)
    fx = fy = (height / 2.0) / math.tan(math.radians(fov_deg) / 2.0)
    cx, cy = width / 2.0, height / 2.0
    xyz: list[float] = []
    rgb: list[int] = []
    used = 0
    for im in images:
        name = im.get("name")
        img_p = images_dir / name
        msk_p = masks_dir / name
        if not img_p.is_file() or not msk_p.is_file():
            continue
        img = np.asarray(Image.open(img_p).convert("RGB"))
        msk = np.asarray(Image.open(msk_p).convert("L")) > 128
        ys, xs = np.where(msk)
        if len(xs) == 0:
            continue
        idx = rng.choice(len(xs), size=min(per_cam, len(xs)), replace=False)
        x_ax, y_ax, z_ax = _basis(im["position"], im["target"], im.get("up") or [0, 1, 0])
        t0 = float(np.dot(np.asarray(im["target"], float) - np.asarray(im["position"], float), z_ax))
        for i in idx:
            u, v = float(xs[i]), float(ys[i])
            d = z_ax + ((u - cx) / fx) * x_ax + ((v - cy) / fy) * y_ax
            d /= (np.linalg.norm(d) or 1.0)
            t = t0 + rng.uniform(-depth_jitter, depth_jitter)
            p = np.asarray(im["position"], float) + d * t
            xyz += [round(float(c), 5) for c in p]
            rgb += [int(c) for c in img[min(img.shape[0] - 1, int(v)), min(img.shape[1] - 1, int(u))]]
        used += 1
    return {"xyz": xyz, "rgb": rgb, "source": "mask-hull", "per_cam": per_cam, "cameras_used": used}


def build_carved_points(images_dir: Path, masks_dir: Path, images: list[dict],
                        width: int = 1920, height: int = 1080, fov_deg: float = 50.0,
                        candidates: int = 120000, keep_max: int = 60000,
                        ratio: float = 0.65, seed: int = 11) -> dict:
    """多视角 mask 空间雕刻种子：包围盒内撒点，保留投影落在 >=ratio 机位 mask 内的点。"""
    rng = np.random.default_rng(seed)
    fx = fy = (height / 2.0) / math.tan(math.radians(fov_deg) / 2.0)
    cx, cy = width / 2.0, height / 2.0
    cams = []
    for im in images:
        x_ax, y_ax, z_ax = _basis(im["position"], im["target"], im.get("up") or [0, 1, 0])
        cams.append((np.asarray(im["position"], float), np.stack([x_ax, y_ax, z_ax], axis=0)))
    hull = build_hull_points(images_dir, masks_dir, images, width, height, fov_deg,
                             per_cam=400, depth_jitter=0.3, seed=seed)
    p = np.asarray(hull["xyz"], float).reshape(-1, 3)
    lo, hi = p.min(0), p.max(0)
    pad = (hi - lo) * 0.05 + 1e-6
    lo, hi = lo - pad, hi + pad
    pts = lo + rng.random((candidates, 3)) * (hi - lo)
    masks = []
    for im in images:
        mp = masks_dir / im.get("name", "")
        masks.append((np.asarray(Image.open(mp).convert("L")) > 128) if mp.is_file() else None)
    inside = np.zeros(len(pts), np.int32)
    total = np.zeros(len(pts), np.int32)
    got = np.zeros(len(pts), bool)
    first_name = np.empty(len(pts), dtype=object)
    first_u = np.full(len(pts), -1, np.int32)
    first_v = np.full(len(pts), -1, np.int32)
    for (pos, R), msk, im in zip(cams, masks, images):
        if msk is None:
            continue
        pc = (pts - pos) @ R.T
        z = pc[:, 2]
        ok = z > 1e-6
        u = np.where(ok, cx + fx * pc[:, 0] / np.maximum(z, 1e-6), -1).astype(np.int32)
        v = np.where(ok, cy + fy * pc[:, 1] / np.maximum(z, 1e-6), -1).astype(np.int32)
        valid = ok & (u >= 0) & (u < width) & (v >= 0) & (v < height)
        total += valid
        hit = np.zeros(len(pts), bool)
        hit[valid] = msk[v[valid], u[valid]]
        inside += hit
        newly = hit & ~got
        if newly.any():
            first_name[newly] = im.get("name")
            first_u[newly] = u[newly]
            first_v[newly] = v[newly]
            got |= newly
    score = inside / np.maximum(total, 1)
    keep_idx = np.where((total >= max(3, len(images) // 3)) & (score >= ratio))[0]
    if len(keep_idx) > keep_max:
        keep_idx = rng.choice(keep_idx, size=keep_max, replace=False)
    imgs = {}
    xyz, rgb = [], []
    for i in keep_idx:
        if not got[i]:
            continue
        name = first_name[i]
        if name not in imgs:
            imgs[name] = np.asarray(Image.open(images_dir / name).convert("RGB"))
        img = imgs[name]
        xyz += [round(float(c), 5) for c in pts[i]]
        rgb += [int(c) for c in img[first_v[i], first_u[i]]]
    return {"xyz": xyz, "rgb": rgb, "source": "mask-carve", "ratio": ratio,
            "kept": len(xyz) // 3, "candidates": int(candidates)}
