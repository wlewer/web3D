#!/usr/bin/env python3
"""每 20 分钟跑一轮训练闭环核查，写 history（守护进程方式运行）。"""
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
while True:
    try:
        subprocess.run([sys.executable, str(ROOT / "scripts" / "check_training_bindings.py"), "--quiet"],
                       cwd=str(ROOT), timeout=600)
    except Exception as e:
        print(f"[audit_loop] round failed: {e}", flush=True)
    time.sleep(1200)
