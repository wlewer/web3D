#!/usr/bin/env python3
"""Package a 12fps per-moment 3DGS sequence in web4D's official delivery layout.

Layout:
  <out-root>/<ModelName>/<ModelName>_<Action>_12fps/time_00000.ply ...

Only PLY files are written inside the action folder. A validation receipt is
written under <out-root>/receipts/ and is not part of the delivery.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import re
import shutil
import time
from pathlib import Path

import numpy as np

FPS = 12
EXPECTED = {1: 13, 2: 25, 4: 49, 8: 97}
NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9_-]*$")
REQUIRED = [
    "x", "y", "z", "opacity",
    "scale_0", "scale_1", "scale_2",
    "rot_0", "rot_1", "rot_2", "rot_3",
    "f_dc_0", "f_dc_1", "f_dc_2",
]
SH_COUNTS = {0, 9, 24, 45}
MAX_FRAME_BYTES = 1 << 30
MAX_ACTION_BYTES = 4 << 30


def valid_name(value: str, label: str) -> str:
    if not NAME_RE.match(value or ""):
        raise ValueError(f"{label} must match {NAME_RE.pattern}: {value!r}")
    if re.search(r"\d{8}", value):
        raise ValueError(f"{label} must not contain a date: {value!r}")
    return value


def read_ply(path: Path) -> tuple[list[str], int, int, np.ndarray]:
    with open(path, "rb") as fh:
        header = b""
        while not header.endswith(b"end_header\n"):
            chunk = fh.readline()
            if not chunk:
                raise ValueError(f"unterminated PLY header: {path}")
            header += chunk
        text = header.decode("ascii", "replace").splitlines()
        if "format binary_little_endian 1.0" not in text:
            raise ValueError(f"not binary_little_endian 1.0: {path}")
        count = 0
        props: list[str] = []
        for line in text:
            if line.startswith("element vertex "):
                count = int(line.split()[-1])
            elif line.startswith("property "):
                props.append(line.split()[-1])
        body = fh.read()
    if count <= 0:
        raise ValueError(f"empty vertex element: {path}")
    if len(body) != count * len(props) * 4:
        raise ValueError(f"PLY body size mismatch: {path}")
    values = np.frombuffer(body, dtype="<f4")
    if not np.isfinite(values).all():
        raise ValueError(f"PLY contains NaN/Inf: {path}")
    return props, count, len(props), values


def validate_frame(path: Path) -> dict:
    size = path.stat().st_size
    if size > MAX_FRAME_BYTES:
        raise ValueError(f"frame exceeds 1GB: {path} ({size} bytes)")
    props, count, prop_count, _ = read_ply(path)
    missing = [name for name in REQUIRED if name not in props]
    if missing:
        raise ValueError(f"missing properties {missing}: {path}")
    sh = sum(1 for name in props if name.startswith("f_rest_"))
    if sh not in SH_COUNTS:
        raise ValueError(f"illegal f_rest column count {sh}: {path}")
    with open(path, "rb") as fh:
        digest = hashlib.file_digest(fh, "sha256").hexdigest()
    return {
        "file": path.name,
        "bytes": size,
        "vertices": count,
        "properties": prop_count,
        "f_rest_columns": sh,
        "sha256": digest,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--model-name", required=True, help="e.g. RobotExpressive-S07")
    ap.add_argument("--action", required=True, help="e.g. Dance")
    ap.add_argument("--source-dir", required=True, help="directory with time_00000.ply...")
    ap.add_argument("--out-root", required=True)
    ap.add_argument("--duration-sec", type=float, required=True, help="1, 2, 4 or 8")
    ap.add_argument("--fps", type=int, default=FPS)
    ap.add_argument("--force", action="store_true", help="replace an existing action folder")
    args = ap.parse_args()

    model = valid_name(args.model_name, "model-name")
    action = valid_name(args.action, "action")
    if args.fps != FPS:
        raise SystemExit(f"fps must be {FPS}, got {args.fps}")
    duration = int(args.duration_sec)
    if duration != args.duration_sec or duration not in EXPECTED:
        raise SystemExit(f"duration-sec must be one of {sorted(EXPECTED)}")
    expected = EXPECTED[duration]

    source = Path(args.source_dir)
    files = sorted(source.glob("time_*.ply"))
    if len(files) < expected:
        raise SystemExit(f"need {expected} frames for {duration}s, found {len(files)}")
    chosen = files[:expected]
    for index, path in enumerate(chosen):
        if path.name != f"time_{index:05d}.ply":
            raise SystemExit(f"non-contiguous frame name: {path.name}")

    records = []
    total = 0
    warnings = []
    for path in chosen:
        rec = validate_frame(path)
        if not 100_000 <= rec["vertices"] <= 160_000:
            warnings.append(f"{path.name}: {rec['vertices']} points outside 100k-160k recommendation")
        total += rec["bytes"]
        records.append(rec)
    if total > MAX_ACTION_BYTES:
        raise SystemExit(f"action exceeds 4GB: {total} bytes")

    folder = f"{model}_{action}_12fps"
    dest = Path(args.out_root) / model / folder
    if dest.exists():
        if not args.force:
            raise SystemExit(f"destination exists (use --force): {dest}")
        shutil.rmtree(dest)
    dest.mkdir(parents=True)

    for index, path in enumerate(chosen):
        shutil.copy2(path, dest / f"time_{index:05d}.ply")

    receipt_dir = Path(args.out_root) / "receipts"
    receipt_dir.mkdir(parents=True, exist_ok=True)
    receipt = {
        "schema": "web4d-4dgs-delivery-receipt/v1",
        "model_name": model,
        "action": action,
        "fps": FPS,
        "duration_sec": duration,
        "frame_count": expected,
        "delivery_dir": str(dest),
        "total_bytes": total,
        "total_gb": round(total / (1 << 30), 4),
        "warnings": warnings,
        "frames": records,
        "created_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }
    receipt_path = receipt_dir / f"{model}_{action}_12fps.json"
    receipt_path.write_text(json.dumps(receipt, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps({
        "ok": True,
        "delivery_dir": str(dest),
        "frames": expected,
        "duration_sec": duration,
        "total_gb": receipt["total_gb"],
        "warnings": len(warnings),
        "receipt": str(receipt_path),
    }, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
