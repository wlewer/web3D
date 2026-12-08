#!/usr/bin/env python3
"""Package per-moment static 3DGS PLYs into a time-indexed sequence.

Output:
  time_00000.ply ... time_XXXXX.ply
  sequence.json   (schema web3d-3dgs-sequence/v1)
"""
from __future__ import annotations

import argparse
import json
import shutil
from pathlib import Path

import numpy as np

SCHEMA = "web3d-3dgs-sequence/v1"


def filter_ply_by_opacity(source: Path, destination: Path, min_opacity: float, fixed_points: int = 0) -> tuple[int, int]:
    """Drop near-invisible floaters while preserving every remaining vertex property."""
    with open(source, "rb") as handle:
        header = b""
        while not header.endswith(b"end_header\n"):
            header += handle.readline()
        lines = header.decode("ascii", "replace").splitlines()
        if not any(line.strip() == "format binary_little_endian 1.0" for line in lines):
            raise ValueError(f"only binary_little_endian PLY is supported: {source}")
        count = 0
        properties: list[str] = []
        for line in lines:
            if line.startswith("element vertex "):
                count = int(line.split()[-1])
            elif line.startswith("property "):
                properties.append(line.split()[-1])
        if "opacity" not in properties:
            raise ValueError(f"PLY has no opacity property: {source}")
        raw = np.frombuffer(handle.read(), dtype="<f4")
        if raw.size != count * len(properties):
            raise ValueError(f"PLY body does not match header: {source}")
        vertices = raw.reshape(count, len(properties))
    opacity = vertices[:, properties.index("opacity")]
    kept = vertices[opacity > min_opacity]
    if fixed_points > 0:
        if len(kept) < fixed_points:
            raise ValueError(f"only {len(kept)} vertices after opacity filter, need {fixed_points}: {source}")
        if len(kept) > fixed_points:
            order = np.argsort(opacity[opacity > min_opacity])[::-1][:fixed_points]
            kept = kept[np.sort(order)]
    new_lines = [f"element vertex {len(kept)}" if line.startswith("element vertex ") else line
                 for line in lines]
    destination.write_bytes(("\n".join(new_lines) + "\n").encode("ascii"))
    with open(destination, "ab") as handle:
        handle.write(kept.astype("<f4").tobytes())
    return count, len(kept)


def package_sequence(
    out: Path,
    frames: list[tuple[int, Path]],
    fps: float,
    action: str = "",
    copy: bool = True,
    min_opacity: float = 0.0,
    fixed_points: int = 0,
) -> dict:
    if not frames:
        raise ValueError("frames is empty")
    if fps <= 0:
        raise ValueError("fps must be > 0")
    frames = sorted(frames, key=lambda item: item[0])
    moments = [moment for moment, _ in frames]
    if len(set(moments)) != len(moments):
        raise ValueError("duplicate moment")
    out.mkdir(parents=True, exist_ok=True)
    entries = []
    for index, (moment, source) in enumerate(frames):
        if not source.is_file():
            raise FileNotFoundError(str(source))
        name = f"time_{index:05d}.ply"
        destination = out / name
        original, kept = 0, 0
        if min_opacity > 0 or fixed_points > 0:
            original, kept = filter_ply_by_opacity(source, destination, min_opacity, fixed_points)
        elif copy:
            shutil.copy2(source, destination)
        else:
            if destination.exists():
                destination.unlink()
            destination.symlink_to(source.resolve())
        entries.append({
            "index": index,
            "file": name,
            "moment": moment,
            "time_sec": round(moment / fps, 6),
            "source": str(source),
            "original_vertices": original or None,
            "vertices": kept or None,
        })
    manifest = {
        "schema": SCHEMA,
        "action": action,
        "fps": fps,
        "frame_count": len(entries),
        "duration_sec": round((moments[-1] - moments[0]) / fps, 6) if len(moments) > 1 else 0.0,
        "playback": "keyframe_swap",
        "format": "ply",
        "coordinate_system": "three.js right-handed Y-up",
        "min_opacity": min_opacity,
        "fixed_points": fixed_points,
        "frames": entries,
    }
    (out / "sequence.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    counts = {entry["vertices"] for entry in entries if entry["vertices"] is not None}
    delivery = {
        "schema": "web3d-4d-delivery/v1",
        "action": action,
        "fps": fps,
        "frames": len(entries),
        "duration": manifest["duration_sec"],
        "points": fixed_points or (next(iter(counts)) if len(counts) == 1 else None),
        "sh_degree": 3,
        "coordinate_system": manifest["coordinate_system"],
        "playback": "frame_swap",
        "fixed_identity": False,
        "export_script_version": "package_3dgs_sequence/v1",
    }
    (out / "delivery.json").write_text(
        json.dumps(delivery, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    return manifest


def _frame(spec: str) -> tuple[int, Path]:
    moment, _, path = spec.partition("=")
    if not path:
        raise argparse.ArgumentTypeError("expected MOMENT=PATH")
    return int(moment), Path(path)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--out", required=True)
    ap.add_argument("--fps", type=float, required=True)
    ap.add_argument("--action", default="")
    ap.add_argument("--frame", action="append", type=_frame, required=True,
                    help="MOMENT=PATH, e.g. 0=/path/m00.ply; repeat per frame")
    ap.add_argument("--no-copy", action="store_true")
    ap.add_argument("--min-opacity", type=float, default=0.0,
                    help="drop vertices with opacity <= this value (binary PLY)")
    ap.add_argument("--fixed-points", type=int, default=0,
                    help="keep the top-N opacity vertices so every frame has the same N")
    args = ap.parse_args()
    manifest = package_sequence(
        Path(args.out), args.frame, args.fps, args.action,
        copy=not args.no_copy, min_opacity=args.min_opacity, fixed_points=args.fixed_points,
    )
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
