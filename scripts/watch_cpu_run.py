#!/usr/bin/env python3
"""Watch one CPU-native training task, then report holdout metrics and gate.

Usage: python scripts/watch_cpu_run.py <uid> [--wait 540]
Prints progress each poll; on completion runs eval_cpu_render + gate evaluate.
"""
import argparse
import json
import os
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
GT = ROOT / "models/opensplat/_work_cpu_orbit_62a76b9c/nerf_project/images/cam_24.png"
MASK = ROOT / "models/opensplat/_work_cpu_orbit_62a76b9c/nerf_project/masks/cam_24.png"


def _token() -> str:
    if os.getenv("WEB3D_TOKEN"):
        return os.environ["WEB3D_TOKEN"]
    user = os.getenv("WEB3D_ADMIN_USER", "admin")
    password = os.getenv("WEB3D_ADMIN_PASS", "")
    if not password:
        sys.exit("set WEB3D_TOKEN or WEB3D_ADMIN_PASS")
    with httpx.Client(base_url="http://127.0.0.1:8000", timeout=60, trust_env=False) as c:
        return c.post("/api/v1/auth/login",
                      json={"username": user, "password": password}).json()["data"]["access_token"]


def report(uid: str) -> None:
    ev = ROOT / f"models/opensplat/{uid}_eval"
    renders = sorted((int(p.stem), p) for p in ev.glob("*.png") if p.stem.isdigit())
    if not renders:
        print("no renders to evaluate", flush=True)
        return
    out = ev / "final_eval.json"
    subprocess.call([
        sys.executable, str(ROOT / "scripts/eval_cpu_render.py"),
        "--render", str(renders[-1][1]), "--gt", str(GT), "--mask", str(MASK), "--out", str(out),
    ])
    r = json.loads(out.read_text(encoding="utf-8"))
    sh = r.get("sharpness") or {}
    print(f"RESULT {uid}: psnr={r['psnr']} ssim={r['ssim']} "
          f"sharpen={sh.get('render_legs')}/{sh.get('render_torso')} "
          f"gt={sh.get('gt_legs')}/{sh.get('gt_torso')}", flush=True)
    con = sqlite3.connect(str(ROOT / "backend/web3d.db"))
    row = con.execute("select id from dev_model_runs where uid=?", (uid,)).fetchone()
    if not row:
        print("no dev_model_runs row", flush=True)
        return
    with httpx.Client(base_url="http://127.0.0.1:8000", timeout=120, trust_env=False) as c:
        tok = _token()
        rr = c.post(f"/api/v1/dev-knowledge/model-runs/{row[0]}/evaluate",
                    headers={"Authorization": f"Bearer {tok}"})
        d = rr.json()
        d = d.get("data") or d
        print("GATE:", d.get("gate_status") or d.get("overall"), flush=True)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("uid")
    ap.add_argument("--wait", type=int, default=540)
    args = ap.parse_args()
    t0 = time.time()
    with httpx.Client(base_url="http://127.0.0.1:8000", timeout=60, trust_env=False) as c:
        h = {"Authorization": f"Bearer {_token()}"}
        d = {}
        while time.time() - t0 < args.wait:
            d = c.get(f"/api/v1/experimental/task/{args.uid}", headers=h).json()
            d = d.get("data") or d
            if d.get("status") in ("completed", "failed"):
                print(f"[{time.strftime('%H:%M:%S')}] {args.uid} {d.get('status')} {d.get('progress')}", flush=True)
                if d.get("status") == "completed":
                    time.sleep(6)
                    report(args.uid)
                return 0
            time.sleep(30)
        print(f"[{time.strftime('%H:%M:%S')}] still {d.get('progress')}% {d.get('step_info')}", flush=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
