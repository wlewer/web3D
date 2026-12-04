#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""从录制棚 4D 数据集 ZIP 中取一个时刻，生成 3DGS 静态 known_poses 训练包。

用途：某模型只有 4D 采集产物、没有 3D 静态包时，复用同一批真实机位帧，
按单一时刻 + GLB 顶点种子生成可直接训练的导入包（orbit_xxxxxxxx）。

用法：
  python scripts/build_static_pack_from_capture.py \
    --zip .workbuddy/tmp-probe/orbit-4d-ui/real-4d-dataset-24-brainstem-start2-auto.zip \
    --glb .workbuddy/BrainStem.glb \
    --actor BrainStem --moment 0 --max-seeds 150000
"""
import argparse
import json
import math
import re
import secrets
import struct
import sys
import zipfile
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
# 复用 glb_to_training_pack 的节点/场景变换；不能直接拿 GLB 原始顶点当世界种子点。
sys.path.insert(0, str(Path(__file__).resolve().parent))
from glb_to_training_pack import world_vertices
sys.path.insert(0, str(ROOT / "vendors" / "openSplat"))
from known_poses import world_to_camera_matrix

IMPORTS = ROOT / "models" / "opensplat" / "_imports"


def view_coverage(seeds, images, width: int, height: int, fov_deg: float) -> dict:
    """Project seeds with the training cameras; a misaligned frame shows up here."""
    pts = np.asarray(seeds, dtype=np.float64)
    fy = (height / 2.0) / math.tan(math.radians(fov_deg) / 2.0)
    ratios = []
    for im in images:
        R, t = world_to_camera_matrix(im["position"], im["target"], im.get("up") or [0, 1, 0])
        cam = pts @ np.asarray(R, dtype=np.float64).T + np.asarray(t, dtype=np.float64)
        z = cam[:, 2]
        u = fy * cam[:, 0] / np.maximum(z, 1e-9) + width / 2.0
        v = fy * cam[:, 1] / np.maximum(z, 1e-9) + height / 2.0
        inside = (z > 0.001) & (u >= 0) & (u < width) & (v >= 0) & (v < height)
        ratios.append(float(inside.mean()))
    arr = np.asarray(ratios)
    return {
        "seed_in_view_mean": round(float(arr.mean()), 3),
        "seed_in_view_min": round(float(arr.min()), 3),
        "views_below_half": int((arr < 0.5).sum()),
    }


def read_glb_positions(path: Path) -> np.ndarray:
    # 录制机位是世界坐标；GLB 里的 POSITION 是本地坐标，必须经过节点/场景变换。
    verts = world_vertices(str(path))
    if not verts:
        raise SystemExit("GLB 未找到 POSITION 顶点")
    return np.asarray(verts, dtype=np.float64)


def prepare_seeds(vertices: np.ndarray, max_seeds: int) -> np.ndarray:
    # 与 glb_to_training_pack.py 同规则：4 位小数去重 + 包围盒 0.05% 抖动，避免低场重建空化
    keys = np.round(vertices, 4)
    _, idx = np.unique(keys, axis=0, return_index=True)
    pts = vertices[np.sort(idx)]
    bbox = pts.max(axis=0) - pts.min(axis=0)
    jitter = np.maximum(bbox, 1e-6) * 0.0005
    rng = np.random.default_rng(7)
    pts = pts + rng.uniform(-1.0, 1.0, pts.shape) * jitter
    if len(pts) > max_seeds:
        pick = np.linspace(0, len(pts) - 1, max_seeds).astype(int)
        pts = pts[pick]
    return pts


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--zip", required=True)
    ap.add_argument("--glb", required=True)
    ap.add_argument("--actor", default="model")
    ap.add_argument("--moment", type=int, default=0, help="取第几个时刻（0 起）")
    ap.add_argument("--max-frames", type=int, default=24)
    ap.add_argument("--max-seeds", type=int, default=150000)
    ap.add_argument("--out", default="")
    args = ap.parse_args()

    zp = Path(args.zip)
    zf = zipfile.ZipFile(zp)
    tf = json.loads(zf.read("transforms_train.json"))
    frames = tf.get("frames") or []
    moments = sorted({f.get("time") for f in frames})
    if not moments:
        raise SystemExit("transforms_train.json 无 frames")
    moment = moments[min(args.moment, len(moments) - 1)]
    subset = [f for f in frames if f.get("time") == moment][: args.max_frames]
    if len(subset) < 8:
        raise SystemExit(f"时刻 {moment} 机位不足 8：{len(subset)}")

    uid = args.out or f"orbit_{secrets.token_hex(4)}"
    dest = IMPORTS / uid
    imgs = dest / "images"
    imgs.mkdir(parents=True, exist_ok=True)

    spec_images = []
    for i, f in enumerate(subset):
        fp = f["file_path"]
        src = fp if fp.lower().endswith(".png") else fp + ".png"
        try:
            blob = zf.read(src)
        except KeyError:
            continue
        name = f"cam_{i:02d}.png"
        (imgs / name).write_bytes(blob)
        m = f["transform_matrix"]
        pos = [m[0][3], m[1][3], m[2][3]]
        fwd = [-m[0][2], -m[1][2], -m[2][2]]  # OpenGL 相机朝 -Z
        n = math.sqrt(sum(v * v for v in fwd)) or 1.0
        fwd = [v / n for v in fwd]
        target = [pos[k] + fwd[k] for k in range(3)]
        up = [m[0][1], m[1][1], m[2][1]]
        spec_images.append({"name": name, "position": pos, "target": target, "up": up})
    if len(spec_images) < 8:
        raise SystemExit(f"可用帧不足 8：{len(spec_images)}")

    verts = read_glb_positions(Path(args.glb))
    seeds = prepare_seeds(verts, args.max_seeds)
    xyz = [round(float(v), 5) for v in seeds.reshape(-1)]
    rgb = [180] * len(xyz)

    fov_deg = round(math.degrees(float(tf.get("camera_angle_y") or 0.87266463)), 3)
    width = int(tf.get("w") or 1920)
    height = int(tf.get("h") or 1080)
    poses = {
        "width": width,
        "height": height,
        "fovDeg": fov_deg,
        "images": spec_images,
        "points": {"xyz": xyz, "rgb": rgb},
    }
    (dest / "poses.json").write_text(json.dumps(poses), encoding="utf-8")

    meta = {
        "uid": uid,
        "source": "orbit-capture-static-from-4d",
        "created_at": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
        "frame_count": len(spec_images),
        "has_poses": True,
        "meta": {
            "sceneId": args.actor,
            "actors": [{"name": args.actor}],
            "trainCams": len(spec_images),
            "resolution": f"{width}x{height}",
            "moment": moment,
            "source_zip": zp.name,
            "seed_source": Path(args.glb).name,
            "seed_count": len(seeds),
        },
    }
    (dest / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2), encoding="utf-8")

    summary = {
        "uid": uid,
        "frames": len(spec_images),
        "moment": moment,
        "resolution": f"{width}x{height}",
        "fov_deg": fov_deg,
        "glb_vertices": int(len(verts)),
        "seeds": int(len(seeds)),
        "coverage": view_coverage(seeds, spec_images, width, height, fov_deg),
        "dir": str(dest),
    }
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
