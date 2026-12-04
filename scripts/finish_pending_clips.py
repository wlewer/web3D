#!/usr/bin/env python3
"""等训练队列空闲后，自动补录缺失动作片段（Jump/Punch）并导入+排队。

流程：
  1. 等待 models/opensplat/_cpu_queue.json 中 queued/running 均为 0（最长 8h）；
  2. 用 Playwright 录制指定 clip（tests/_oc_capture_clips.mjs，JWT 注入免登录）；
  3. 对每个新 ZIP 调 import_4d_moments.py --moments auto4 --enqueue；
  4. 跑 check_training_bindings.py 输出核查结果。
日志：backend/logs/finish_pending_clips.log
"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
QUEUE = ROOT / "models" / "opensplat" / "_cpu_queue.json"
OUT = ROOT / "tests" / "out" / "orbit"


def queue_busy() -> bool:
    if not QUEUE.is_file():
        return False
    try:
        items = json.loads(QUEUE.read_text(encoding="utf-8"))
    except Exception:
        return False
    return any(i.get("state") in ("queued", "waiting", "running") for i in items if isinstance(i, dict))


def mint_token() -> str:
    from dotenv import load_dotenv
    load_dotenv(ROOT / "backend" / ".env")
    sys.path.insert(0, str(ROOT / "backend"))
    from app.core.security import create_access_token
    return create_access_token({"sub": "f678f785-d65a-4b02-a841-f4ae026f3d8a", "username": "admin"})


def main() -> int:
    clips = os.environ.get("PENDING_CLIPS", "Jump,Punch")
    print(f"[{time.strftime('%H:%M:%S')}] waiting for queue idle (clips={clips})", flush=True)
    deadline = time.time() + 8 * 3600
    while queue_busy() and time.time() < deadline:
        time.sleep(60)
    if queue_busy():
        print("队列 8h 仍忙，退出", flush=True)
        return 2
    print(f"[{time.strftime('%H:%M:%S')}] queue idle -> capture", flush=True)
    OUT.mkdir(parents=True, exist_ok=True)
    before = {p.name for p in OUT.glob("4d-RobotExpressive-*.zip")}
    env = dict(os.environ)
    env["OC_TOKEN"] = mint_token()
    env["CLIPS"] = clips
    r = subprocess.run(["node", str(ROOT / "tests" / "_oc_capture_clips.mjs")], cwd=str(ROOT), env=env)
    print(f"capture rc={r.returncode}", flush=True)
    new_zips = sorted({p.name for p in OUT.glob("4d-RobotExpressive-*.zip")} - before)
    print("new zips:", new_zips, flush=True)
    for name in new_zips:
        zp = OUT / name
        rr = subprocess.run([sys.executable, str(ROOT / "scripts" / "import_4d_moments.py"),
                             str(zp), "--profile", "RobotExpressive", "--moments", "auto4", "--enqueue"],
                            cwd=str(ROOT))
        print(f"import {name} rc={rr.returncode}", flush=True)
    subprocess.run([sys.executable, str(ROOT / "scripts" / "check_training_bindings.py")], cwd=str(ROOT))
    print(f"[{time.strftime('%H:%M:%S')}] done", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
