#!/usr/bin/env python3
"""Record the standard 48-view RobotExpressive V2 action set.

Default actions follow the old 24v top-PSNR groups. Each action is captured as
one 48-camera / 10-moment zip (480 frames); no import or training is triggered.
"""
from __future__ import annotations

import json
import os
import subprocess
import sys
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "tests" / "out" / "orbit"
DEFAULT_ACTIONS = "Dance:2,Death:1,Jump:1,Punch:1"


def mint_token() -> str:
    from dotenv import load_dotenv

    load_dotenv(ROOT / "backend" / ".env")
    sys.path.insert(0, str(ROOT / "backend"))
    from app.core.security import create_access_token

    return create_access_token(
        {"sub": "f678f785-d65a-4b02-a841-f4ae026f3d8a", "username": "admin"}
    )


def parse_actions(spec: str) -> list[tuple[str, int]]:
    out = []
    for part in spec.split(","):
        part = part.strip()
        if not part:
            continue
        name, _, seg = part.partition(":")
        out.append((name.strip(), max(1, int(seg or "1"))))
    return out


def validate_zip(path: Path) -> dict:
    with zipfile.ZipFile(path) as z:
        meta = json.loads(z.read("metadata.json"))
    rig = meta.get("rig") or {}
    motion = meta.get("motion") or {}
    summary = {
        "file": path.name,
        "frameCount": meta.get("frameCount"),
        "width": meta.get("width"),
        "height": meta.get("height"),
        "camera_count": rig.get("camera_count"),
        "moment_count": rig.get("moment_count"),
        "duration_sec": rig.get("duration_sec"),
        "radius_m": rig.get("radius_m"),
        "clip_name": motion.get("clip_name"),
        "segment_index": motion.get("segment_index"),
        "segment_count": motion.get("segment_count"),
        "clip_duration_sec": motion.get("clip_duration_sec"),
    }
    problems = []
    if summary["camera_count"] != 48:
        problems.append(f"camera_count={summary['camera_count']}")
    if summary["moment_count"] != 10:
        problems.append(f"moment_count={summary['moment_count']}")
    if summary["frameCount"] != 480:
        problems.append(f"frameCount={summary['frameCount']}")
    if (summary["width"], summary["height"]) != (1920, 1080):
        problems.append(f"size={summary['width']}x{summary['height']}")
    if problems:
        raise RuntimeError(f"{path.name}: non-standard {problems}")
    return summary


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    actions = parse_actions(os.environ.get("ROBOT_V2_ACTIONS", DEFAULT_ACTIONS))
    env = dict(os.environ)
    env["OC_TOKEN"] = mint_token()
    env["CAMS"] = "48"
    results = []
    failures = []
    for action, segment in actions:
        before = {p.name for p in OUT.glob(f"4d-RobotExpressive-{action}*.zip")}
        env["ACTION"] = action
        env["SEGMENT"] = str(segment)
        print(f"[robot-v2] capture {action} S{segment}", flush=True)
        rc = subprocess.run(
            ["node", str(ROOT / "tests" / "_oc_capture_robot_v2.mjs")],
            cwd=str(ROOT),
            env=env,
        ).returncode
        news = sorted(
            {p.name for p in OUT.glob(f"4d-RobotExpressive-{action}*.zip")} - before
        )
        if rc != 0 or not news:
            failures.append(f"{action} S{segment}: capture rc={rc}, new={news}")
            print(f"[robot-v2] FAILED {action} S{segment}", flush=True)
            continue
        path = OUT / news[-1]
        try:
            info = validate_zip(path)
        except Exception as exc:
            failures.append(f"{action} S{segment}: {exc}")
            print(f"[robot-v2] INVALID {exc}", flush=True)
            continue
        info["action"] = action
        info["segment"] = segment
        info["path"] = str(path)
        info["size"] = path.stat().st_size
        results.append(info)
        print(f"[robot-v2] OK {json.dumps(info, ensure_ascii=False)}", flush=True)
    report = {"actions": actions, "results": results, "failures": failures}
    (OUT / "capture-robot-v2.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8"
    )
    print(f"[robot-v2] done ok={len(results)} fail={len(failures)}", flush=True)
    return 0 if not failures else 1


if __name__ == "__main__":
    raise SystemExit(main())
