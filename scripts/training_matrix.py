#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Standardized training-evidence matrix.

Reads models/opensplat/<uid>.meta.json + <uid>.ply and optional shots/view_<uid>.png,
prints a Markdown table (and optional CSV) with provenance, geometry and sharpness.

Usage:
  python scripts/training_matrix.py
  python scripts/training_matrix.py --uids verify48_800,known48_15k,robot3000_150k
  python scripts/training_matrix.py --csv .workbuddy/training_matrix.csv
"""
import argparse
import csv
import json
import re
import struct
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "models" / "opensplat"
SHOTS = ROOT / "shots"


def ply_stats(path):
    data = path.read_bytes()
    end = data.index(b"end_header")
    off = end + len(b"end_header")
    while data[off] != 0x0A:
        off += 1
    off += 1
    head = data[:end].decode("latin1")
    n = int(re.search(r"element\s+vertex\s+(\d+)", head).group(1))
    size = {"char": 1, "uchar": 1, "short": 2, "ushort": 2, "int": 4, "uint": 4, "float": 4, "double": 8}
    props, offs, cur = [], {}, 0
    for line in head.split("\n"):
        p = line.split()
        if p[:1] == ["property"]:
            props.append((p[2], p[1]))
            offs[p[2]] = cur
            cur += size[p[1]]
    fmt = "<f" if dict(props)["x"] == "float" else "<d"
    xyz = np.empty((n, 3), dtype=np.float64)
    for i in range(n):
        base = off + i * cur
        xyz[i] = [struct.unpack_from(fmt, data, base + offs[k])[0] for k in "xyz"]
    dist = ((xyz - np.median(xyz, axis=0)) ** 2).sum(axis=1) ** 0.5
    d50 = float(np.median(dist))
    return {
        "gauss": n,
        "d50": d50,
        "p99": float(np.percentile(dist, 99)),
        "rel": float((dist > 1.6 * d50).mean()),
        "abs3": float((dist > 3.0).mean()),
    }


def sharpness(path):
    """Laplacian variance over non-black pixels (object region) of a viewer26 screenshot."""
    try:
        from PIL import Image
        im = Image.open(path).convert("L")
        a = np.asarray(im, dtype=np.float32)
        mask = a > 20
        if mask.sum() < 100:
            return None
        lap = (-4 * a[1:-1, 1:-1] + a[:-2, 1:-1] + a[2:, 1:-1] + a[1:-1, :-2] + a[1:-1, 2:])
        m = mask[1:-1, 1:-1]
        return float(lap[m].var())
    except Exception:
        return None


def one(uid):
    meta_path = MODELS / f"{uid}.meta.json"
    ply_path = MODELS / f"{uid}.ply"
    if not meta_path.exists() or not ply_path.exists():
        return None
    meta = json.loads(meta_path.read_text(encoding="utf-8"))
    st = ply_stats(ply_path)
    shot = SHOTS / f"view_{uid}.png"
    row = {
        "uid": uid,
        "source": meta.get("source") or "—",
        "frames": meta.get("image_count") or "—",
        "reg": meta.get("colmap_registered") or "—",
        "points": meta.get("points") or meta.get("colmap_points") or "—",
        "matcher": meta.get("matcher") or "—",
        "iters": f"{meta.get('train_iters') or meta.get('iters') or '—'}→{meta.get('final_step') or '—'}",
        "densify": f"{meta.get('densify_from')}->{meta.get('densify_until')}" if meta.get("densify_from") is not None else "engine",
        "mask": meta.get("mask_count", "—"),
        "image": meta.get("image") or "—",
        "dur_s": meta.get("duration_sec") or "—",
        "created": meta.get("created_at") or "—",
        "size_mb": round(ply_path.stat().st_size / 1048576, 2),
        "shot": str(shot.relative_to(ROOT)) if shot.exists() else "",
    }
    row.update({k: (round(v, 4) if isinstance(v, float) else v) for k, v in st.items()})
    row["sharp"] = round(sharpness(shot), 2) if shot.exists() else None
    return row


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--uids", default="", help="comma separated; default = all with meta")
    ap.add_argument("--csv", default="")
    args = ap.parse_args()
    uids = [u.strip() for u in args.uids.split(",") if u.strip()]
    if not uids:
        uids = sorted(p.name[:-10] for p in MODELS.glob("*.meta.json"))
    rows = [r for r in (one(u) for u in uids) if r]
    rows.sort(key=lambda r: r["created"])
    cols = ["uid", "source", "frames", "reg", "points", "matcher", "iters", "densify", "mask", "gauss", "rel", "d50", "sharp", "size_mb", "dur_s", "image", "created", "shot"]
    print("| " + " | ".join(cols) + " |")
    print("|" + "|".join(["---"] * len(cols)) + "|")
    for r in rows:
        vals = []
        for c in cols:
            v = r.get(c)
            if c == "rel" and isinstance(v, float):
                v = f"{v:.1%}"
            vals.append("" if v is None else str(v))
        print("| " + " | ".join(vals) + " |")
    if args.csv:
        with open(args.csv, "w", newline="", encoding="utf-8-sig") as f:
            w = csv.DictWriter(f, fieldnames=cols)
            w.writeheader()
            for r in rows:
                w.writerow({c: r.get(c) for c in cols})
        print(f"\nCSV: {args.csv}", file=sys.stderr)


if __name__ == "__main__":
    main()
