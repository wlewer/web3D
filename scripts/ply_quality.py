#!/usr/bin/env python3
"""Audit a gaussian PLY: radial extent + true kNN floater rate.

Usage:
  python scripts/ply_quality.py models/opensplat/xxx.ply [--json out.json]

rel_outliers is radial distance from the median center (not a floater rate).
knn_outlier_pct is the share whose mean 8-NN distance is >3x the median.
"""
import argparse
import json
import sys
from pathlib import Path

import numpy as np
from scipy.spatial import cKDTree

SIZES = {
    "float": 4, "float32": 4, "double": 8,
    "uchar": 1, "uint8": 1, "char": 1, "int8": 1,
    "ushort": 2, "uint16": 2, "short": 2, "int16": 2,
    "uint": 4, "uint32": 4, "int": 4, "int32": 4,
}


def read_xyz_opacity(path: Path):
    with open(path, "rb") as f:
        header = []
        while True:
            line = f.readline()
            if not line:
                raise ValueError("PLY header incomplete")
            text = line.decode("ascii", "replace").strip()
            header.append(text)
            if text == "end_header":
                break
        if "format binary_little_endian 1.0" not in header:
            raise ValueError("only binary_little_endian PLY is supported")
        n = int(next(x.split()[-1] for x in header if x.startswith("element vertex")))
        props = [tuple(x.split()[1:3]) for x in header if x.startswith("property ")]
        if [p[1] for p in props[:3]] != ["x", "y", "z"]:
            raise ValueError("first three vertex properties must be x/y/z")
        offsets, off = [], 0
        for typ, _ in props:
            offsets.append(off)
            off += SIZES.get(typ, 1)
        raw = f.read(n * off)
        if len(raw) < n * off:
            raise ValueError("truncated vertex data")
        buf = np.frombuffer(raw, dtype=np.uint8).reshape(n, off)

        def column(name):
            idx = next(i for i, (_, nm) in enumerate(props) if nm == name)
            typ = props[idx][0]
            size = SIZES[typ]
            if size not in (4, 8):
                return None
            dtype = "<f4" if size == 4 else "<f8"
            chunk = buf[:, offsets[idx]:offsets[idx] + size].copy().tobytes()
            return np.frombuffer(chunk, dtype=dtype).astype(np.float64)

        xyz = np.stack([column("x"), column("y"), column("z")], axis=1)
        opacity = column("opacity")
        return xyz, opacity


def audit(path: Path) -> dict:
    xyz, opacity = read_xyz_opacity(path)
    center = np.median(xyz, axis=0)
    d = np.linalg.norm(xyz - center, axis=1)
    med = float(np.median(d)) or 1.0
    stats = {
        "path": str(path),
        "vertices": int(len(xyz)),
        "bbox_min": [round(float(v), 3) for v in xyz.min(axis=0)],
        "bbox_max": [round(float(v), 3) for v in xyz.max(axis=0)],
        "radial_median": round(med, 4),
        "rel_outliers": round(float((d > 1.6 * med).mean() * 100), 2),
        "d50": round(float(np.percentile(d, 50)), 4),
        "p99": round(float(np.percentile(d, 99)), 4),
    }
    if opacity is not None:
        alpha = 1 / (1 + np.exp(-opacity))
        stats["opacity_lt_0_05_pct"] = round(float((alpha < 0.05).mean() * 100), 2)
    if len(xyz) >= 9:
        dist, _ = cKDTree(xyz).query(xyz, k=8)
        nn = dist[:, 1:].mean(axis=1)
        nn_med = float(np.median(nn)) or 1e-9
        stats.update({
            "knn_outlier_pct": round(float((nn > 3 * nn_med).mean() * 100), 3),
            "knn_p99_ratio": round(float(np.percentile(nn, 99) / nn_med), 2),
        })
    return stats


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("ply")
    parser.add_argument("--json", default="")
    args = parser.parse_args()
    path = Path(args.ply)
    if not path.is_file():
        print(f"PLY 不存在: {path}", file=sys.stderr)
        return 2
    stats = audit(path)
    print(json.dumps(stats, ensure_ascii=False, indent=2))
    if args.json:
        Path(args.json).write_text(json.dumps(stats, ensure_ascii=False, indent=2), encoding="utf-8")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
