#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""运维健康巡检（只读）——项目「闭环能力」的看门狗底座。

设计原则（对应 DSH 的 Heartbeat Watchdog，但更保守）：
  1. **只读**：不杀进程、不删文件、不重启服务、不改 DB。先能"看见"，再谈"自动修"。
  2. **不打扰在跑的转换**：发现活跃 splat-transform（LOD/碰撞）只报告，绝不建议重启。
  3. **可被 cron 调用**：输出稳定（人类可读 + 末尾一行 JSON），退出码 0=健康 / 1=有异常。

检查项（都是本项目真实踩过的坑）：
  A. 服务端口   —— 8000 后端 / 5173 前端 是否在听（今天进程被回收 exit 127 两次）
  B. 僵尸记录   —— DB 里 running/queued 但 status.json >15min 未更新且无进程
  C. 隐形建造   —— 存在 splat-transform 进程，但 DB 里没有对应 running 记录（删了行还在烧）
  D. 终态一致   —— 产物 lod-meta.json 已存在，但任务记录仍停在 running/90%（界面假卡）
  E. 磁盘余量   —— <15GB 告警（<10GB 会拖累 LOD/碰撞）
  F. 中间件     —— _lod_tmp 占用（可回收提示，不自动删）

用法：
  py scripts/ops_health_check.py            # 人类可读
  py scripts/ops_health_check.py --json     # 只输出 JSON（给 cron/告警用）
"""
import argparse
import json
import os
import socket
import sqlite3
import subprocess
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "backend" / "web3d.db"
CONVERTED = ROOT / "models" / "converted"
PORTS = [(8000, "backend"), (5173, "frontend")]
STALE_SEC = 15 * 60
DISK_WARN_GB = 15.0


def _port_ok(port: int, timeout: float = 1.5) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=timeout):
            return True
    except OSError:
        return False


def _splat_procs() -> list:
    """当前在跑的 splat-transform / 体素化进程（PID + 简短命令行）。"""
    out = []
    try:
        if os.name == "nt":
            r = subprocess.run(
                ["powershell", "-NoProfile", "-Command",
                 "Get-CimInstance Win32_Process -Filter \"Name='node.exe'\" | "
                 "Where-Object { $_.CommandLine -match 'splat-transform' } | "
                 "ForEach-Object { \"$($_.ProcessId)|$($_.CommandLine)\" }"],
                capture_output=True, text=True, timeout=20,
            )
            for line in (r.stdout or "").splitlines():
                if "|" in line:
                    pid, cmd = line.split("|", 1)
                    out.append({"pid": int(pid), "cmd": cmd[:160]})
    except Exception:  # noqa: BLE001
        pass
    return out


def _rows():
    if not DB.is_file():
        return []
    try:
        c = sqlite3.connect(f"file:{DB}?mode=ro", uri=True)
        c.row_factory = sqlite3.Row
        return [dict(x) for x in c.execute(
            "select id, task_id, status, progress, message, model_id, file_name,"
            "       output_path, updated_at from convert_tasks"
            " where status in ('running','queued','partial','paused')"
            " order by updated_at desc limit 200")]
    except Exception:  # noqa: BLE001
        return []


def _status_json_mtime(task_id: str):
    p = CONVERTED / task_id / "status.json"
    try:
        return p.stat().st_mtime if p.is_file() else None
    except OSError:
        return None


def check() -> dict:
    now = time.time()
    report = {"ts": time.strftime("%Y-%m-%d %H:%M:%S"), "issues": [], "info": {}}

    # A. 端口
    for port, name in PORTS:
        ok = _port_ok(port)
        report["info"][f"port_{port}"] = "up" if ok else "DOWN"
        if not ok:
            report["issues"].append({
                "kind": "port_down", "severity": "high",
                "detail": f"{name} :{port} 未监听（进程可能被回收）",
            })

    # 进程
    procs = _splat_procs()
    report["info"]["splat_procs"] = len(procs)
    busy = bool(procs)

    # B/C/D. 任务记录一致性
    rows = _rows()
    report["info"]["active_rows"] = len(rows)
    for r in rows:
        tid = r.get("task_id") or r.get("id")
        mt = _status_json_mtime(tid)
        age = (now - mt) if mt else None
        # D. 终态一致：产物已存在却仍 running/90%
        meta = CONVERTED / (Path(str(r.get("file_name") or "")).stem) / "lod-meta.json"
        if r.get("status") == "running" and str(r.get("progress")) == "90" and meta.is_file():
            report["issues"].append({
                "kind": "terminal_unwritten", "severity": "medium", "task": tid,
                "detail": f"lod-meta.json 已存在但记录仍 running/90%（界面假卡）",
            })
        # B. 僵尸：记录在跑、状态文件长时间没更新、且没有进程
        if r.get("status") in ("running", "partial") and age is not None and age > STALE_SEC and not busy:
            report["issues"].append({
                "kind": "zombie_record", "severity": "high", "task": tid,
                "detail": f"{r.get('status')} 但 status.json 已 {int(age/60)} 分钟未更新、且无建造进程",
            })
        if age is not None and age > STALE_SEC * 4:
            report["issues"].append({
                "kind": "stale_status", "severity": "medium", "task": tid,
                "detail": f"status.json 已 {int(age/60)} 分钟未更新（参考）",
            })

    # C. 隐形建造：有进程但没有对应 running 记录
    if busy and not any(r.get("status") == "running" for r in rows):
        report["issues"].append({
            "kind": "invisible_build", "severity": "high",
            "detail": f"检测到 {len(procs)} 个 splat-transform 进程，但 DB 无 running 记录"
                      f"（记录被删/未落库 ⇒ 页面看不到、机器在烧）",
            "pids": [p["pid"] for p in procs],
        })

    # E. 磁盘
    try:
        import shutil
        free_gb = shutil.disk_usage(str(ROOT)).free / (1 << 30)
        report["info"]["disk_free_gb"] = round(free_gb, 1)
        if free_gb < DISK_WARN_GB:
            report["issues"].append({
                "kind": "disk_low", "severity": "high" if free_gb < 10 else "medium",
                "detail": f"D 盘仅剩 {free_gb:.1f}GB（<10GB 会拖累 LOD/碰撞）",
            })
    except Exception:  # noqa: BLE001
        pass

    # F. _lod_tmp 占用（只报告）
    try:
        tot = 0
        if CONVERTED.is_dir():
            for t in CONVERTED.glob("*/_lod_tmp"):
                tot += sum(f.stat().st_size for f in t.rglob("*") if f.is_file())
        report["info"]["lod_tmp_gb"] = round(tot / (1 << 30), 1)
        if tot > 20 * (1 << 30):
            report["issues"].append({
                "kind": "lod_tmp_large", "severity": "low",
                "detail": f"_lod_tmp 合计 {tot/(1<<30):.1f}GB（keep_intermediates=开 的缓存，可择机清理）",
            })
    except Exception:  # noqa: BLE001
        pass

    report["healthy"] = not any(i["severity"] == "high" for i in report["issues"])
    return report


def main() -> int:
    try:  # Windows 控制台默认 GBK，强制 UTF-8 输出，避免中文/符号报错
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", action="store_true", help="只输出 JSON")
    a = ap.parse_args()
    rep = check()

    if a.json:
        print(json.dumps(rep, ensure_ascii=False))
    else:
        print(f"== 巡检 {rep['ts']} ==")
        print("服务: " + ", ".join(f"{k.split('_')[1]}:{v}" for k, v in rep["info"].items() if k.startswith("port_")))
        print(f"建造进程: {rep['info'].get('splat_procs', 0)} ｜ 活跃记录: {rep['info'].get('active_rows', 0)}"
              f" ｜ 磁盘: {rep['info'].get('disk_free_gb', '?')}GB ｜ _lod_tmp: {rep['info'].get('lod_tmp_gb', '?')}GB")
        if not rep["issues"]:
            print("[OK] 无异常（只读巡检，未做任何修改）")
        else:
            for i in rep["issues"]:
                flag = {"high": "[HIGH]", "medium": "[WARN]", "low": "[INFO]"}[i["severity"]]
                print(f"{flag} [{i['kind']}] {i['detail']}")
        print("JSON>> " + json.dumps({"healthy": rep["healthy"], "issues": len(rep["issues"])}, ensure_ascii=False))
    return 0 if rep["healthy"] else 1


if __name__ == "__main__":
    sys.exit(main())
