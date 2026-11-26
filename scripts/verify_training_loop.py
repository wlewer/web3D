#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Training-loop audit: image capability, pipeline gate, meta provenance, KB record.

Usage:
  python scripts/verify_training_loop.py --uid verify48_800
  python scripts/verify_training_loop.py --uid verify48_800 --compare opensplat_72ab55d8
  python scripts/verify_training_loop.py --uid verify48_800 --skip-docker

Exit code 0 = all checks passed, 1 = at least one failed.
"""
import argparse
import json
import os
import re
import sqlite3
import struct
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MODELS = ROOT / "models" / "opensplat"
PIPELINE = ROOT / "vendors" / "openSplat" / "train_pipeline.py"
DB = ROOT / "backend" / "web3d.db"
DEFAULT_IMAGE = os.getenv("OPENSPLAT_IMAGE", "opensplat:cpu")
UPGRADE_IMAGE = os.getenv("OPENSPLAT_UPGRADE_IMAGE", "opensplat:cpu-upgrade-p0")

results = []


def check(name, ok, detail=""):
    results.append((name, bool(ok), detail))
    print(f"[{'PASS' if ok else 'FAIL'}] {name}" + (f" - {detail}" if detail else ""))


def image_flags(image):
    try:
        r = subprocess.run(
            ["docker", "run", "--rm", "--entrypoint", "opensplat", image, "--help"],
            capture_output=True, text=True, encoding="utf-8", errors="replace", timeout=120,
        )
        return set(re.findall(r"--([a-z0-9][a-z0-9-]*)", (r.stdout or "") + (r.stderr or "")))
    except Exception as e:
        print(f"  image probe failed for {image}: {e}")
        return set()


def ply_vertex_count(path):
    with open(path, "rb") as fh:
        head = fh.read(4096).decode("ascii", "ignore")
    m = re.search(r"element\s+vertex\s+(\d+)", head)
    return int(m.group(1)) if m else None


def ply_outliers(path, radius=3.0):
    """Scale-relative outlier stats. `rel` = share beyond 1.6x median distance (shape-aware)."""
    try:
        import numpy as np
    except Exception:
        return None
    data = Path(path).read_bytes()
    end = data.index(b"end_header")
    off = end + len(b"end_header")
    while data[off] != 0x0A:
        off += 1
    off += 1
    head = data[:end].decode("latin1")
    n = int(re.search(r"element\s+vertex\s+(\d+)", head).group(1))
    props, offs, cur = [], {}, 0
    size = {"char": 1, "uchar": 1, "short": 2, "ushort": 2, "int": 4, "uint": 4, "float": 4, "double": 8}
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
        "n": n,
        "d50": d50,
        "p99": float(np.percentile(dist, 99)),
        "rel": float((dist > 1.6 * d50).mean()),
        "abs3": float((dist > radius).mean()),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--uid", default="verify48_800")
    ap.add_argument("--compare", default="", help="older PLY uid for A/B outlier comparison")
    ap.add_argument("--skip-docker", action="store_true")
    args = ap.parse_args()

    if not args.skip_docker:
        base = image_flags(DEFAULT_IMAGE)
        up = image_flags(UPGRADE_IMAGE)
        check("default image exists and is probed", bool(base), DEFAULT_IMAGE)
        check("default image lacks densify flags (expected for 1.1.4)", "densify-from" not in base)
        check("upgrade image supports densify flags", "densify-from" in up, UPGRADE_IMAGE)

    src = PIPELINE.read_text(encoding="utf-8")
    check("pipeline has image capability resolver", "_effective_opensplat_image" in src)
    check("pipeline refuses short runs without densify support", "拒绝提交" in src)

    meta_path = MODELS / f"{args.uid}.meta.json"
    check("meta.json exists", meta_path.exists(), str(meta_path))
    meta = json.loads(meta_path.read_text(encoding="utf-8")) if meta_path.exists() else {}
    required = ["source", "image", "image_count", "train_iters", "mask_count"]
    missing = [k for k in required if meta.get(k) is None]
    check("meta has required provenance fields", not missing, f"missing={missing}" if missing else "")
    if meta.get("source") == "colmap":
        check("meta has COLMAP stats", meta.get("colmap_registered") is not None and meta.get("colmap_points") is not None)
    if meta.get("train_iters", 0) and int(meta.get("train_iters", 0)) <= 3000:
        check("short run recorded densify window", meta.get("densify_from") is not None, f"{meta.get('densify_from')}->{meta.get('densify_until')}")

    ply_path = MODELS / f"{args.uid}.ply"
    check("PLY exists", ply_path.exists(), str(ply_path))
    if ply_path.exists():
        n = ply_vertex_count(ply_path)
        check("PLY has vertices", bool(n), f"{n:,}" if n else "")
        out = ply_outliers(ply_path)
        if out:
            check("PLY scale-relative outliers < 35%", out["rel"] < 0.35,
                  f"{out['rel']:.1%}; d50={out['d50']:.2f} p99={out['p99']:.2f} (abs3m={out['abs3']:.1%})")
        if args.compare:
            old_path = MODELS / f"{args.compare}.ply"
            if old_path.exists():
                old = ply_outliers(old_path)
                old_n = ply_vertex_count(old_path)
                print(f"  compare {args.compare}: verts={old_n:,} rel={old['rel']:.1%} abs3m={old['abs3']:.1%}" if old else "")
                if old and out:
                    check("new run has no more relative outliers than old", out["rel"] <= old["rel"] + 0.02,
                          f"{old['rel']:.1%} -> {out['rel']:.1%}")
            else:
                check("compare PLY exists", False, str(old_path))

    if DB.exists():
        con = sqlite3.connect(str(DB))
        try:
            row = con.execute(
                "select stage, (select count(*) from dev_attempts a where a.item_id=i.id),"
                " (select count(*) from dev_evidence e where e.item_id=i.id)"
                " from dev_items i where i.number=48"
            ).fetchone()
            if row:
                check("KB-0048 has attempts and evidence", row[1] > 0 and row[2] > 0, f"stage={row[0]} attempts={row[1]} evidence={row[2]}")
            else:
                check("KB-0048 exists", False)
        finally:
            con.close()

    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)}/{len(results)} checks passed")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
