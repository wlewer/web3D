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
IMPORTS = ROOT / "models" / "opensplat" / "_imports"


def read_glb_positions(path: Path) -> np.ndarray:
    data = path.read_bytes()
    magic, version, length = struct.unpack("<III", data[:12])
    if magic != 0x46546C67:
        raise SystemExit("不是 GLB 文件")
    off = 12
    doc = None
    bin_chunk = None
    while off < length:
        clen, ctype = struct.unpack("<II", data[off:off + 8])
        chunk = data[off + 8:off + 8 + clen]
        if ctype == 0x4E4F534A:
            doc = json.loads(chunk.decode("utf-8"))
        elif ctype == 0x004E4942:
            bin_chunk = chunk
        off += 8 + clen
    if doc is None or bin_chunk is None:
        raise SystemExit("GLB 缺少 JSON/BIN chunk")
    accessors = doc.get("accessors") or []
    views = doc.get("bufferViews") or []
    chunks = []
    for mesh in doc.get("meshes") or []:
        for prim in mesh.get("primitives") or []:
            ai = (prim.get("attributes") or {}).get("POSITION")
            if ai is None:
                continue
            acc = accessors[ai]
            if acc.get("type") != "VEC3" or acc.get("componentType") != 5126:
                continue
            bv = views[acc["bufferView"]]
            start = bv.get("byteOffset", 0) + acc.get("byteOffset", 0)
            count = acc["count"]
            raw = bin_chunk[start:start + count * 12]
            chunks.append(np.frombuffer(raw, dtype="<f4").reshape(-1, 3))
    if not chunks:
        raise SystemExit("GLB 未找到 POSITION 顶点")
    return np.concatenate(chunks, axis=0).astype(np.float64)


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
        "dir": str(dest),
    }
    print(json.dumps(summary, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
