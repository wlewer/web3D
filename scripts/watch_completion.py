#!/usr/bin/env python3
"""等待本档案 56 个切片全部训练完成，写完成报告后退出（nohup 常驻）。"""
import sqlite3
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
QUEUE = ROOT / "models" / "opensplat" / "_cpu_queue.json"
OUT = ROOT / "models" / "opensplat" / "_audit"
PROFILE = "ee78c687-ff55-4a96-af96-44dfc2566600"

def done_count() -> tuple[int, int]:
    import json
    q = json.loads(QUEUE.read_text(encoding="utf-8")) if QUEUE.is_file() else []
    active = sum(1 for i in q if i.get("state") in ("queued", "waiting", "running"))
    con = sqlite3.connect(str(ROOT / "backend" / "web3d.db"))
    rows = con.execute(
        "select count(distinct r.import_uid) from dev_model_runs r join orbit_capture_sessions s "
        "on r.import_uid = s.import_uid where s.profile_id=? and r.status='completed' "
        "and (r.snapshot_json like '%\"final_step\": 1000%' or r.snapshot_json like '%\"final_step\":1000%')",
        (PROFILE,)).fetchone()
    return (rows[0] if rows else 0), active

while True:
    trained, active = done_count()
    if trained >= 56 and active == 0:
        break
    time.sleep(120)

OUT.mkdir(parents=True, exist_ok=True)
r = subprocess.run([sys.executable, str(ROOT / "scripts" / "check_training_bindings.py")],
                   cwd=str(ROOT), capture_output=True, text=True)
rep = OUT / "COMPLETED.md"
line = (f"# 训练完成\n\n- 完成时间: {datetime.now():%Y-%m-%d %H:%M:%S}\n"
        f"- 动作: RobotExpressive 9 个片段 / 56 个时刻切片\n"
        f"- 核查输出:\n\n```\n{r.stdout[-2000:]}\n```\n")
rep.write_text(line, encoding="utf-8")
print("completed", datetime.now(), flush=True)
