#!/usr/bin/env python3
"""Bundle a prepared 4D dataset for a cloud 24GB GPU training run."""
from __future__ import annotations

import argparse
import hashlib
import json
import sys
import zipfile
from pathlib import Path


def sha256(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("dataset_dir")
    ap.add_argument("--out", required=True)
    args = ap.parse_args()
    d = Path(args.dataset_dir)
    manifest = json.loads((d / "dataset_manifest.json").read_text(encoding="utf-8"))
    if not manifest.get("has_masks"):
        print("FAIL dataset has no masks")
        return 1
    files = sorted(p for p in d.rglob("*") if p.is_file() and p.name != "bundle_manifest.json")
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    readme = "\n".join([
        "web3D 4D training bundle",
        f"cams={manifest['camera_count']} moments={manifest['moment_count']} frames={manifest['frame_count']} fps={manifest['fps']}",
        "layout: images/cam_XX, masks/cam_XX, poses/cam_XX.txt, sparse/0, times.txt",
        "",
        "REQUIRED: canonical 4D model (4DGaussians / Open4DGS / equivalent).",
        "Do NOT train each moment as an independent 3DGS.",
        "First run: 50-frame pilot; record VRAM/time/PSNR; then full 49/193.",
        "Export: time_00000.ply ... with identical N/order/SH; validate with scripts/check_4d_delivery.py.",
        "",
    ])
    with zipfile.ZipFile(out, "w", zipfile.ZIP_STORED) as z:
        for p in files:
            z.write(p, arcname=str(p.relative_to(d)).replace("\\", "/"))
        z.writestr("README_TRAIN.txt", readme)
    info = {
        "dataset": str(d),
        "zip": str(out),
        "bytes": out.stat().st_size,
        "sha256": sha256(out),
        "files": len(files) + 1,
        "manifest": manifest,
    }
    (out.with_suffix(".manifest.json")).write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({k: info[k] for k in ("zip", "bytes", "sha256", "files")}, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main())
