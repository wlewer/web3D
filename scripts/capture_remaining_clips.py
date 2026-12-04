#!/usr/bin/env python3
"""补录 RobotExpressive 剩余动作片段（Death/No/Sitting/Standing）→ 导入 fit4 时刻 → 排队。"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "tests" / "out" / "orbit"
CLIPS = os.environ.get("REMAIN_CLIPS", "Death,No,Sitting,Standing").split(",")


def mint_token() -> str:
    from dotenv import load_dotenv
    load_dotenv(ROOT / "backend" / ".env")
    sys.path.insert(0, str(ROOT / "backend"))
    from app.core.security import create_access_token
    return create_access_token({"sub": "f678f785-d65a-4b02-a841-f4ae026f3d8a", "username": "admin"})


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    env = dict(os.environ)
    env["OC_TOKEN"] = mint_token()
    printed = {k: False for k in CLIPS}
    for clip in CLIPS:
        before = {p.name for p in OUT.glob("4d-RobotExpressive-*.zip")}
        env["CLIPS"] = clip
        print(f"[remaining] capture {clip}", flush=True)
        subprocess.run(["node", str(ROOT / "tests" / "_oc_capture_clips.mjs")], cwd=str(ROOT), env=env)
        news = sorted({p.name for p in OUT.glob("4d-RobotExpressive-*.zip")} - before)
        if not news:
            print(f"[remaining] {clip}: no zip captured", flush=True)
            continue
        zp = OUT / news[-1]
        print(f"[remaining] import {zp.name}", flush=True)
        r = subprocess.run([sys.executable, str(ROOT / "scripts" / "import_4d_moments.py"),
                            str(zp), "--profile", "RobotExpressive", "--moments", "fit4", "--enqueue"],
                           cwd=str(ROOT))
        print(f"[remaining] import rc={r.returncode}", flush=True)
    print("[remaining] done", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
