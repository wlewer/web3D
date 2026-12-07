#!/usr/bin/env python3
"""Validate a per-frame 3DGS delivery folder (time_00000.ply ...)."""
from __future__ import annotations

import argparse
import json
import re
import sys
from pathlib import Path

import numpy as np

REQUIRED = {"x", "y", "z", "opacity", "scale_0", "scale_1", "scale_2",
            "rot_0", "rot_1", "rot_2", "rot_3", "f_dc_0", "f_dc_1", "f_dc_2"}
SH_COUNTS = {3, 12, 27, 48}


def header(path: Path) -> tuple[int, list[str], bytes]:
    raw = path.read_bytes()
    end = raw.find(b"end_header\n")
    if not raw.startswith(b"ply") or end < 0:
        raise ValueError("not a PLY or missing end_header")
    head = raw[:end + 11]
    text = head.decode("ascii", "ignore")
    m = re.search(r"element\s+vertex\s+(\d+)", text)
    if not m:
        raise ValueError("missing element vertex")
    props = [ln.split()[-1] for ln in text.splitlines() if ln.startswith("property ")]
    return int(m.group(1)), props, raw[end + 11:]


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("action_dir")
    ap.add_argument("--min-frames", type=int, default=12)
    ap.add_argument("--require-delivery", action="store_true")
    ap.add_argument("--deep", action="store_true", help="scan all binary floats for NaN/Inf")
    args = ap.parse_args()
    d = Path(args.action_dir)
    problems: list[str] = []
    warnings: list[str] = []
    files = sorted(d.glob("time_*.ply"))
    if not files:
        print("FAIL 没有 time_*.ply")
        return 1
    nums = []
    for p in files:
        m = re.fullmatch(r"time_(\d{5})\.ply", p.name)
        if not m:
            problems.append(f"命名不规范: {p.name}")
        else:
            nums.append(int(m.group(1)))
    if nums != list(range(len(nums))):
        problems.append(f"帧号不连续: {nums[:5]}…")
    if len(files) < args.min_frames:
        problems.append(f"帧数 {len(files)} < {args.min_frames}")
    total = sum(p.stat().st_size for p in files)
    if total > 4 * 1024**3:
        problems.append(f"总大小 {total/1024**3:.2f}GB > 4GB")
    for p in files:
        if p.stat().st_size > 1024**3:
            problems.append(f"{p.name} >1GB")

    base_n = None
    base_props = None
    for p in files:
        try:
            n, props, body = header(p)
        except Exception as exc:
            problems.append(f"{p.name}: {exc}")
            continue
        if not REQUIRED.issubset(set(props)):
            problems.append(f"{p.name}: 缺必需属性")
        rest_count = len([x for x in props if x.startswith("f_rest_")])
        sh_total = rest_count + 3
        if sh_total not in SH_COUNTS:
            problems.append(f"{p.name}: SH 列数 {sh_total} 不在 3/12/27/48")
        if base_n is None:
            base_n, base_props = n, props
        else:
            if n != base_n:
                problems.append(f"{p.name}: N={n} != {base_n}")
            if props != base_props:
                problems.append(f"{p.name}: 属性列顺序/数量不一致")
        if args.deep and base_props is not None:
            try:
                arr = np.frombuffer(body, dtype=np.float32)
                if arr.size % len(base_props) != 0:
                    problems.append(f"{p.name}: binary 长度不是浮点属性整数倍")
                elif not np.isfinite(arr).all():
                    problems.append(f"{p.name}: 含 NaN/Inf")
            except Exception as exc:
                problems.append(f"{p.name}: deep check 失败 {exc}")

    delivery = d / "delivery.json"
    if not delivery.is_file():
        (problems if args.require_delivery else warnings).append("缺 delivery.json")
    else:
        try:
            dj = json.loads(delivery.read_text(encoding="utf-8"))
            if dj.get("frames") is not None and int(dj["frames"]) != len(files):
                problems.append(f"delivery.frames={dj['frames']} != {len(files)}")
            if dj.get("points") is not None and base_n is not None and int(dj["points"]) != base_n:
                problems.append(f"delivery.points={dj['points']} != N={base_n}")
            if "fixed_identity" in dj and dj.get("fixed_identity") is not True:
                problems.append("delivery.fixed_identity != true")
            if dj.get("fps") and dj.get("duration") is not None and len(files) > 1:
                expect = (len(files) - 1) / float(dj["fps"])
                if abs(expect - float(dj["duration"])) > 1e-3:
                    problems.append(f"duration 应为 (N-1)/fps={expect:.6f}，实际 {dj['duration']}")
        except Exception as exc:
            problems.append(f"delivery.json 无法解析: {exc}")

    out = {
        "dir": str(d), "frames": len(files), "points": base_n,
        "sh_columns": (len([x for x in (base_props or []) if x.startswith("f_rest_")]) + 3
                        if base_props else None),
        "total_gb": round(total / 1024**3, 3), "problems": problems, "warnings": warnings,
    }
    print(json.dumps(out, ensure_ascii=False, indent=2))
    print("PASS" if not problems else f"FAIL ({len(problems)})")
    return 0 if not problems else 1


if __name__ == "__main__":
    sys.exit(main())
