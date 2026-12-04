#!/usr/bin/env python3
"""监听 tests/out/orbit 新录制的 4D ZIP，自动导入 4 个时刻并排队（守护进程）。"""
import json
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "tests" / "out" / "orbit"
STATE = ROOT / "models" / "opensplat" / "_imports" / "_imported_zips.json"
STATE.parent.mkdir(parents=True, exist_ok=True)


def load() -> set[str]:
    if STATE.is_file():
        try:
            return set(json.loads(STATE.read_text(encoding="utf-8")))
        except Exception:
            return set()
    return set()


def save(done: set[str]) -> None:
    STATE.write_text(json.dumps(sorted(done), ensure_ascii=False, indent=1), encoding="utf-8")


done = load()
print(f"[zip-watch] watching {OUT}, already {len(done)}", flush=True)
while True:
    for zp in sorted(OUT.glob("4d-RobotExpressive-*.zip"), key=lambda p: p.stat().st_mtime):
        name = zp.name
        if name in done:
            continue
        print(f"[zip-watch] importing {name}", flush=True)
        r = subprocess.run([sys.executable, str(ROOT / "scripts" / "import_4d_moments.py"),
                            str(zp), "--profile", "RobotExpressive", "--moments", "auto4", "--enqueue"],
                           cwd=str(ROOT))
        if r.returncode == 0:
            done.add(name)
            save(done)
        else:
            print(f"[zip-watch] import failed rc={r.returncode}: {name}", flush=True)
    time.sleep(45)
