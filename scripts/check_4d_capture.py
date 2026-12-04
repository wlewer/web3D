#!/usr/bin/env python3
"""Validate a 4D capture ZIP against the P0 training-input contract."""
from __future__ import annotations

import argparse
import io
import json
import re
import sys
import zipfile
from pathlib import Path

from PIL import Image

try:
    from provenance_contract import has_alpha_mask
except ImportError:  # imported as scripts.check_4d_capture
    from scripts.provenance_contract import has_alpha_mask


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("zip_path")
    ap.add_argument("--min-cams", type=int, default=12)
    ap.add_argument("--max-cams", type=int, default=24)
    ap.add_argument("--fps", type=int, default=24)
    ap.add_argument("--frames", type=int, default=49)
    ap.add_argument("--skip-alpha", action="store_true")
    ap.add_argument("--json", action="store_true")
    args = ap.parse_args()

    path = Path(args.zip_path)
    problems: list[str] = []
    z = zipfile.ZipFile(path)
    try:
        meta = json.loads(z.read("metadata.json"))
    except Exception as exc:
        print(f"FAIL 缺少/无法读取 metadata.json: {exc}")
        return 1
    rig = meta.get("rig") or {}
    cams = int(rig.get("camera_count") or 0)
    moments = int(rig.get("moment_count") or 0)
    fps = int(meta.get("timeline_fps") or 0)
    frames = int(meta.get("frameCount") or 0)
    if not (args.min_cams <= cams <= args.max_cams):
        problems.append(f"camera_count={cams} 不在 {args.min_cams}–{args.max_cams}")
    if fps != args.fps:
        problems.append(f"timeline_fps={fps} != {args.fps}")
    if moments != args.frames:
        problems.append(f"moment_count={moments} != {args.frames}")
    if frames != cams * moments:
        problems.append(f"frameCount={frames} != {cams}×{moments}")
    if not has_alpha_mask(meta):
        problems.append("has_alpha_mask=false（缺前景 mask）")

    names = z.namelist()
    images = [n for n in names if re.fullmatch(r"images/cam_\d+/\d{5}\.png", n)]
    if len(images) != frames:
        problems.append(f"images={len(images)} != frameCount={frames}")
    by_cam: dict[str, set[int]] = {}
    for n in images:
        m = re.match(r"images/(cam_\d+)/(\d{5})\.png", n)
        if m:
            by_cam.setdefault(m.group(1), set()).add(int(m.group(2)))
    for cam, idxs in by_cam.items():
        if idxs != set(range(moments)):
            problems.append(f"{cam} 时刻不连续/缺帧: {len(idxs)}/{moments}")
    if len(by_cam) != cams:
        problems.append(f"camera dirs={len(by_cam)} != {cams}")

    times = []
    try:
        lines = [ln.strip() for ln in z.read("times.txt").decode("utf-8").splitlines() if ln.strip() and not ln.startswith("#")]
        times = [float(x) for x in lines]
    except Exception as exc:
        problems.append(f"times.txt 无法读取: {exc}")
    if len(times) != moments:
        problems.append(f"times={len(times)} != moments={moments}")
    elif any(b <= a for a, b in zip(times, times[1:])):
        problems.append("times.txt 非单调递增")
    elif moments > 1:
        step = (times[-1] - times[0]) / (moments - 1)
        if abs(step - 1.0 / fps) > 1e-4:
            problems.append(f"时间步长 {step:.6f} != 1/{fps}")

    empty = 0
    if not args.skip_alpha:
        for n in images:
            try:
                im = Image.open(io.BytesIO(z.read(n))).convert("RGBA")
                alpha = im.getchannel("A")
                hist = alpha.histogram()
                if sum(hist[1:]) / (im.width * im.height) < 0.005:
                    empty += 1
            except Exception:
                empty += 1
        if empty:
            problems.append(f"alpha 空帧 {empty}/{len(images)}")

    result = {
        "zip": path.name,
        "cams": cams,
        "moments": moments,
        "frames": frames,
        "fps": fps,
        "duration": round((times[-1] - times[0]) if times else 0, 6),
        "alpha": has_alpha_mask(meta),
        "empty_alpha_frames": empty,
        "problems": problems,
    }
    print(json.dumps(result, ensure_ascii=False, indent=2))
    print("PASS" if not problems else f"FAIL ({len(problems)})")
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
