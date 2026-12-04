#!/usr/bin/env python3
"""Check whether this machine is suitable for the 4D training stage."""
from __future__ import annotations

import argparse
import shutil
import subprocess
import sys


def run(cmd: list[str]) -> tuple[int, str]:
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=20)
        return p.returncode, (p.stdout or p.stderr).strip()
    except Exception as exc:
        return 1, str(exc)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--min-vram-gb", type=float, default=24)
    args = ap.parse_args()
    smi = shutil.which("nvidia-smi")
    if not smi:
        print("FAIL nvidia-smi 不存在：没有可用的 NVIDIA 驱动/GPU")
        return 2
    rc, out = run([smi, "--query-gpu=name,memory.total,driver_version,compute_cap", "--format=csv,noheader"])
    if rc != 0:
        print(f"FAIL nvidia-smi 查询失败: {out[:300]}")
        return 2
    rows = []
    ok = False
    for line in out.splitlines():
        parts = [x.strip() for x in line.split(",")]
        name = parts[0] if parts else "?"
        mem = 0.0
        if len(parts) > 1:
            try:
                mem = float(parts[1].replace("MiB", "").strip()) / 1024
            except ValueError:
                mem = 0
        rows.append({"name": name, "vram_gb": round(mem, 1), "driver": parts[2] if len(parts) > 2 else "",
                     "compute": parts[3] if len(parts) > 3 else ""})
        if mem >= args.min_vram_gb:
            ok = True
    print({"gpus": rows, "required_vram_gb": args.min_vram_gb, "pass": ok})
    if not ok:
        print(f"FAIL 无 ≥{args.min_vram_gb:g}GB 显存 GPU；4D 训练先不要在本机启动")
        print("建议：24GB 级 NVIDIA（RTX 3090/4090 或云端），优先 Ubuntu 24.04 原生；Open4DGS 未验证 WSL2")
        return 2
    print("PASS 具备 4D 训练显存门槛；仍需按 50 帧试训确认实际占用")
    return 0


if __name__ == "__main__":
    sys.exit(main())
