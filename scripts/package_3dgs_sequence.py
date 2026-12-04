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

SCHEMA = "web3d-3dgs-sequence/v1"


def package_sequence(
    out: Path,
    frames: list[tuple[int, Path]],
    fps: float,
    action: str = "",
    copy: bool = True,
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
        if copy:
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
        "frames": entries,
    }
    (out / "sequence.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2), encoding="utf-8"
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
    args = ap.parse_args()
    manifest = package_sequence(
        Path(args.out), args.frame, args.fps, args.action, copy=not args.no_copy
    )
    print(json.dumps(manifest, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
