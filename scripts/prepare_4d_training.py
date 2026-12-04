#!/usr/bin/env python3
"""Convert a 4D capture ZIP into a training-ready multi-camera dataset.

Default layout matches Open4DGS/COLMAP preparation:
  images/cam_XX/00000.png
  masks/cam_XX/00000.png      (binary alpha, 255=subject)
  poses/cam_XX.txt
  sparse/0/
  transforms_train.json
  times.txt / frame_timestamps.json
  dataset_manifest.json
"""
from __future__ import annotations

import argparse
import io
import json
import shutil
import sys
import zipfile
from pathlib import Path

import numpy as np
from PIL import Image

try:
    from provenance_contract import has_alpha_mask
except ImportError:  # imported as scripts.prepare_4d_training
    from scripts.provenance_contract import has_alpha_mask


def training_grade_summary(meta: dict) -> dict:
    grade_info = meta.get("training_grade") or {}
    grade = str(grade_info.get("grade") or "")
    return {
        "training_grade": grade or None,
        "training_grade_ok": grade in ("T1", "T2"),
        "training_grade_warnings": grade_info.get("warnings") or [],
        "quality_pass_rate_pct": (grade_info.get("metrics") or {}).get("qualityPassRatePct"),
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("zip_path")
    ap.add_argument("--out", required=True)
    ap.add_argument("--skip-images", action="store_true")
    args = ap.parse_args()
    src = Path(args.zip_path)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    z = zipfile.ZipFile(src)
    meta = json.loads(z.read("metadata.json"))
    rig = meta.get("rig") or {}
    cams = int(rig.get("camera_count") or 0)
    moments = int(rig.get("moment_count") or 0)
    fps = int(meta.get("timeline_fps") or 0)
    alpha = has_alpha_mask(meta)
    if not alpha:
        print("FAIL capture has_alpha_mask=false; generate foreground masks first")
        return 1
    image_names = [n for n in z.namelist() if n.startswith("images/cam_") and n.endswith(".png")]
    if len(image_names) != cams * moments:
        print(f"FAIL images={len(image_names)} != {cams}×{moments}")
        return 1

    masks = 0
    empty = []
    if not args.skip_images:
        for n in image_names:
            rel = Path(n)
            dst = out / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            data = z.read(n)
            try:
                im = Image.open(io.BytesIO(data)).convert("RGBA")
            except Exception as exc:
                print(f"FAIL decode {n}: {exc}")
                return 1
            dst.write_bytes(data)
            alpha = np.asarray(im.getchannel("A"))
            if float((alpha > 0).mean()) < 0.005:
                empty.append(n)
            mdst = out / "masks" / rel.relative_to("images")
            mdst.parent.mkdir(parents=True, exist_ok=True)
            Image.fromarray(((alpha > 0).astype(np.uint8) * 255), mode="L").save(mdst)
            masks += 1
        if empty:
            print(f"FAIL empty alpha frames: {len(empty)} e.g. {empty[:3]}")
            return 1

    for n in z.namelist():
        if n.startswith("sparse/") and not n.endswith("/"):
            dst = out / n
            dst.parent.mkdir(parents=True, exist_ok=True)
            dst.write_bytes(z.read(n))
    for name in ("transforms_train.json", "times.txt", "poses"):
        if name == "poses":
            for n in z.namelist():
                if n.startswith("poses/") and not n.endswith("/"):
                    dst = out / n
                    dst.parent.mkdir(parents=True, exist_ok=True)
                    dst.write_bytes(z.read(n))
        elif name in z.namelist():
            (out / name).write_bytes(z.read(name))
    (out / "metadata.json").write_bytes(z.read("metadata.json"))

    times = [float(x) for x in z.read("times.txt").decode("utf-8").splitlines() if x.strip() and not x.startswith("#")]
    manifest = {
        "schema": "web3d-4d-training-dataset/v1",
        "source_zip": src.name,
        "camera_count": cams,
        "moment_count": moments,
        "frame_count": cams * moments,
        "fps": fps,
        "duration_sec": round(times[-1] - times[0], 6) if len(times) > 1 else 0,
        "has_masks": masks == cams * moments,
        "mask_count": masks,
        "coordinate_system": (meta.get("capture") or {}).get("coordinate_system"),
        "layout": "images/cam_XX + masks/cam_XX + sparse/0 + times.txt",
        "training_note": "Use one canonical 4D model; never train each moment as an independent 3DGS.",
        **training_grade_summary(meta),
    }
    (out / "dataset_manifest.json").write_text(json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8")
    (out / "frame_timestamps.json").write_text(json.dumps({
        "fps": fps, "frames": len(times), "start_sec": times[0] if times else 0,
        "end_sec": times[-1] if times else 0, "times": times,
    }, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    print(f"OUT {out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
