#!/usr/bin/env python3
"""Validate a per-frame static 3DGS sequence for frame-swap playback.

Contract: 4DGS supplier delivery sheet v1.0 (2026-12-04).
No fixed identity, no canonical ordering, no equal point count across frames.
"""
from __future__ import annotations

import argparse
import json
import re
from pathlib import Path

import numpy as np

SH_TOTALS = {3, 12, 27, 48}
REQUIRED = {"x", "y", "z", "opacity", "f_dc_0", "f_dc_1", "f_dc_2",
            "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3"}


def read_ply(path: Path, deep: bool = False) -> dict:
    with open(path, "rb") as handle:
        header = b""
        while not header.endswith(b"end_header\n"):
            line = handle.readline()
            if not line:
                raise ValueError("missing end_header")
            header += line
        lines = header.decode("ascii", "replace").splitlines()
        fmt = next((line.split()[-2] for line in lines if line.startswith("format ")), "")
        count = 0
        properties: list[str] = []
        for line in lines:
            if line.startswith("element vertex "):
                count = int(line.split()[-1])
            elif line.startswith("property "):
                properties.append(line.split()[-1])
        finite = True
        if deep:
            raw = np.frombuffer(handle.read(), dtype="<f4")
            finite = bool(raw.size == count * len(properties) and np.isfinite(raw).all())
    missing = sorted(REQUIRED - set(properties))
    rest = len([p for p in properties if p.startswith("f_rest_")])
    return {
        "format": fmt,
        "vertices": count,
        "properties": len(properties),
        "sh_total": rest + 3,
        "missing": missing,
        "finite": finite,
        "bytes": path.stat().st_size,
    }


def check_sequence(directory: Path, deep: bool = False) -> dict:
    manifest_path = directory / "sequence.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8")) if manifest_path.is_file() else {}
    names = [frame.get("file") for frame in manifest.get("frames") or []]
    if not names:
        names = sorted(p.name for p in directory.glob("*.ply"))
    times = [frame.get("time_sec") for frame in manifest.get("frames") or []]
    problems: list[str] = []
    warnings: list[str] = []

    if not names:
        problems.append("no PLY frames")
    indexes = []
    for name in names:
        match = re.fullmatch(r"(?:time_)?(\d{5})\.ply", name or "")
        if not match:
            problems.append(f"invalid frame name: {name}")
        else:
            indexes.append(int(match.group(1)))
        if not (directory / str(name)).is_file():
            problems.append(f"missing frame: {name}")
    if indexes and indexes != list(range(len(indexes))):
        problems.append(f"frame index not contiguous: {indexes[:5]}...")
    if len(times) == len(names) and any(b <= a for a, b in zip(times, times[1:])):
        problems.append("time_sec not strictly increasing")
    if len(names) < 12:
        warnings.append(f"only {len(names)} frames; switch test only (formal sample 12-25)")

    frames = []
    total_bytes = 0
    sh_values = set()
    for name in names:
        path = directory / str(name)
        if not path.is_file():
            continue
        try:
            info = read_ply(path, deep=deep)
        except Exception as exc:
            problems.append(f"{name}: {exc}")
            continue
        total_bytes += info["bytes"]
        if info["missing"]:
            problems.append(f"{name}: missing properties {info['missing']}")
        if info["sh_total"] not in SH_TOTALS:
            problems.append(f"{name}: SH columns {info['sh_total']} not in 3/12/27/48")
        if not info["finite"]:
            problems.append(f"{name}: NaN/Inf in vertex data")
        if info["bytes"] > 1024 ** 3:
            problems.append(f"{name}: >1GB")
        if not info["format"].startswith("binary_little_endian"):
            warnings.append(f"{name}: format {info['format'] or '?'} (binary_little_endian preferred)")
        sh_values.add(info["sh_total"])
        frames.append({"file": name, **info})

    if total_bytes > 4 * 1024 ** 3:
        problems.append("total size >4GB")
    if len(sh_values) > 1:
        warnings.append(f"SH columns differ across frames: {sorted(sh_values)} (allowed, verify color)")
    for frame in frames:
        if not 100_000 <= frame["vertices"] <= 160_000:
            warnings.append(f"{frame['file']}: {frame['vertices']} points outside 100k-160k")

    return {
        "dir": str(directory),
        "frames": len(names),
        "points": [frame["vertices"] for frame in frames],
        "sh_columns": sorted(sh_values),
        "total_gb": round(total_bytes / (1024 ** 3), 4),
        "problems": problems,
        "warnings": warnings[:20],
        "frames_detail": frames,
    }


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("action_dir")
    ap.add_argument("--deep", action="store_true", help="scan vertex floats for NaN/Inf")
    ap.add_argument("--json", default="")
    args = ap.parse_args()
    report = check_sequence(Path(args.action_dir), deep=args.deep)
    text = json.dumps(report, ensure_ascii=False, indent=2)
    print(text)
    if args.json:
        Path(args.json).write_text(text, encoding="utf-8")
    return 1 if report["problems"] else 0


if __name__ == "__main__":
    raise SystemExit(main())
