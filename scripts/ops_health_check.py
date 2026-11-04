#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""运维健康巡检 + 三类安全自修（L2 看门狗底座）。

用法：
  py scripts/ops_health_check.py                 # 只读巡检（默认，绝不改任何东西）
  py scripts/ops_health_check.py --json          # 只读巡检，末行输出 JSON
  py scripts/ops_health_check.py --fix           # 巡检 + 三类安全自修（写 DB/状态文件/拉起服务）
  py scripts/ops_health_check.py --fix --json

三类"安全自修"（其余一律只报告，绝不动作）：
  ① 僵尸记录：DB running/partial 且 **updated_at 超 30 分钟无变化** + 无建造进程
     ⇒ 标 failed（并同步 status.json，防止后端重启把它当孤儿重新排队白烧一轮）
  ② 终态不一致：产物 lod-meta.json 已存在、记录仍 running 且 progress>=90 且已无心跳
     ⇒ 补写 completed/100（含真实体积）
  ③ 服务掉线：端口无监听 **且当前没有建造进程** ⇒ 拉起后端/前端
     （有建造进程时绝不重启，避免打断几小时的 LOD/碰撞任务）

为什么以 updated_at 为准而不是 status.json：碰撞体任务是 DB-only（没有 status.json），
但两者都每 60s 心跳写一次 DB；心跳停了 = 任务真的没了。status.json 只作辅助证据。

审计：每次决策（含 dry-run 的"将会做什么"）追加到工作区根目录 AUTO-MODE.md。
只读原则：不删任何文件、不动模型源文件、不改 model_url。
"""
import argparse
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "backend" / "web3d.db"
CONVERTED = ROOT / "models" / "converted"
AUDIT = ROOT / "AUTO-MODE.md"
PORTS = [(8000, "backend"), (5173, "frontend")]
STALE_WARN_SEC = 15 * 60
STALE_FIX_SEC = 30 * 60
DISK_WARN_GB = 15.0


# ---------------- 基础探测 ----------------
def _port_ok(port: int, timeout: float = 1.5) -> bool:
    try:
        with socket.create_connection(("127.0.0.1", port), timeout=timeout):
            return True
    except OSError:
        return False


def _splat_procs() -> list:
    """当前在跑的 splat-transform 进程（PID + 简短命令行）。"""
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


def _age_sec(ts_str) -> float:
    """DB 里存 naive UTC（如 2026-11-04 07:53:42）→ 与 utcnow 比较。"""
    if not ts_str:
        return 1e9
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d %H:%M:%S.%f"):
        try:
            return (datetime.utcnow() - datetime.strptime(str(ts_str), fmt)).total_seconds()
        except Exception:  # noqa: BLE001
            continue
    return 1e9


def _db(ro: bool = True):
    if ro:
        return sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=5)
    return sqlite3.connect(str(DB), timeout=10)


def _active_rows():
    if not DB.is_file():
        return []
    try:
        c = _db(True)
        c.row_factory = sqlite3.Row
        rows = [dict(x) for x in c.execute(
            "select id, task_id, status, progress, message, model_id, file_name,"
            "       output_path, updated_at from convert_tasks"
            " where status in ('running','queued','partial','paused')"
            " order by updated_at desc limit 200")]
        c.close()
        return rows
    except Exception:  # noqa: BLE001
        return []


def _product_dir(row) -> Path | None:
    stem = Path(str(row.get("file_name") or "")).stem
    if not stem or stem in ("碰撞体", "未知文件"):
        return None
    p = CONVERTED / stem
    return p if p.is_dir() else None


def _dir_size_mb(d: Path) -> float:
    tot = 0
    try:
        for p in d.iterdir():
            if p.name == "_lod_tmp":
                continue
            if p.is_file():
                tot += p.stat().st_size
            elif p.is_dir():
                tot += sum(f.stat().st_size for f in p.rglob("*") if f.is_file())
    except OSError:
        pass
    return tot / (1024 * 1024)


def _status_json(task_id: str) -> Path:
    return CONVERTED / task_id / "status.json"


# ---------------- 审计 ----------------
def _audit(lines: list) -> None:
    if not lines:
        return
    try:
        new = not AUDIT.exists()
        with AUDIT.open("a", encoding="utf-8") as f:
            if new:
                f.write("# AUTO-MODE 自动决策审计\n\n"
                        "由 scripts/ops_health_check.py 在 --fix / dry-run 时追加。\n"
                        "每行 = 一次自动决策（级别｜任务｜动作｜证据）。\n\n")
            f.write(f"## {time.strftime('%Y-%m-%d %H:%M:%S')}\n")
            for ln in lines:
                f.write(f"- {ln}\n")
            f.write("\n")
    except Exception:  # noqa: BLE001
        pass


# ---------------- 自修动作 ----------------
def _fix_zombie(row) -> str:
    tid = row.get("task_id") or row.get("id")
    age_min = int(_age_sec(row.get("updated_at")) / 60)
    old_pg = row.get("progress")
    msg = (f"巡检自动修正：任务超 {age_min} 分钟无心跳且无建造进程（原 {row.get('status')} "
           f"{old_pg}%），判定失联")
    c = _db(False)
    try:
        c.execute("update convert_tasks set status='failed', progress=0, message=?, updated_at=? "
                  "where id=? or task_id=?",
                  (msg, datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"), row.get("id"), tid))
        c.commit()
    finally:
        c.close()
    sj = _status_json(tid)
    if sj.is_file():
        try:
            d = json.loads(sj.read_text(encoding="utf-8"))
            d.update(status="failed", progress=0, message=msg,
                     updated_at=time.strftime("%Y-%m-%d %H:%M:%S"))
            sj.write_text(json.dumps(d, ensure_ascii=False), encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass
    return msg


def _fix_terminal(row) -> str:
    tid = row.get("task_id") or row.get("id")
    d = _product_dir(row)
    size_mb = _dir_size_mb(d) if d else 0
    msg = f"分级 LOD 建造完成（{size_mb:.0f}MB），已原地升级为 lod-sog 流式"
    c = _db(False)
    try:
        c.execute("update convert_tasks set status='completed', progress=100, message=?, updated_at=? "
                  "where id=? or task_id=?",
                  (msg, datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S"), row.get("id"), tid))
        c.commit()
    finally:
        c.close()
    sj = _status_json(tid)
    if sj.is_file():
        try:
            dd = json.loads(sj.read_text(encoding="utf-8"))
            dd.update(status="completed", progress=100, message=msg,
                      updated_at=time.strftime("%Y-%m-%d %H:%M:%S"))
            sj.write_text(json.dumps(dd, ensure_ascii=False), encoding="utf-8")
        except Exception:  # noqa: BLE001
            pass
    return f"{msg}（lod-meta.json 已确认存在，补写终态）"


def _start_service(which: str) -> str:
    py = str(ROOT / ".venv312" / "Scripts" / "python.exe")
    flags = 0
    if os.name == "nt":
        flags = getattr(subprocess, "DETACHED_PROCESS", 0) | getattr(subprocess, "CREATE_NEW_PROCESS_GROUP", 0)
    if which == "backend":
        log = ROOT / "backend" / "logs" / "uvicorn.out.log"
        log.parent.mkdir(parents=True, exist_ok=True)
        f = open(log, "a", encoding="utf-8", errors="replace")
        p = subprocess.Popen([py, "-m", "uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"],
                             cwd=str(ROOT / "backend"), stdout=f, stderr=subprocess.STDOUT,
                             creationflags=flags, close_fds=True)
        return f"backend 已拉起（pid={p.pid}）"
    log = ROOT / "logs" / "vite.log"
    log.parent.mkdir(parents=True, exist_ok=True)
    f = open(log, "a", encoding="utf-8", errors="replace")
    # 不用 shell=True（安全）：直接调 npm.cmd，参数为受控列表
    p = subprocess.Popen(["npm.cmd", "run", "dev"], cwd=str(ROOT), stdout=f, stderr=subprocess.STDOUT,
                         creationflags=flags, close_fds=True)
    return f"frontend 已拉起（pid={p.pid}）"


# ---------------- 主巡检 ----------------
def check(fix: bool = False) -> dict:
    rep = {"ts": time.strftime("%Y-%m-%d %H:%M:%S"), "mode": "fix" if fix else "dry-run",
           "issues": [], "audit": [], "info": {}}

    ports = {}
    for port, name in PORTS:
        ok = _port_ok(port)
        ports[name] = ok
        rep["info"][f"port_{port}"] = "up" if ok else "DOWN"
    procs = _splat_procs()
    rep["info"]["splat_procs"] = len(procs)
    busy = bool(procs)

    rows = _active_rows()
    rep["info"]["active_rows"] = len(rows)

    for r in rows:
        tid = r.get("task_id") or r.get("id")
        age = _age_sec(r.get("updated_at"))
        d = _product_dir(r)
        has_meta = bool(d and (d / "lod-meta.json").is_file())

        # ② 终态不一致（先判，避免被 ① 误标成 failed）
        if (r.get("status") == "running" and int(r.get("progress") or 0) >= 90
                and has_meta and age > STALE_WARN_SEC):
            act = _fix_terminal(r) if fix else f"将会补写 completed/100（{_dir_size_mb(d):.0f}MB）"
            rep["audit"].append(f"[{'FIX' if fix else 'DRY'}] 终态补齐 {tid}：{act}")
            rep["issues"].append({"kind": "terminal_unwritten", "severity": "medium",
                                  "task": tid, "action": act})
            continue

        # ① 僵尸记录
        if r.get("status") in ("running", "partial") and age > STALE_FIX_SEC and not busy:
            act = _fix_zombie(r) if fix else f"将会标 failed（{int(age / 60)} 分钟无心跳、无建造进程）"
            rep["audit"].append(f"[{'FIX' if fix else 'DRY'}] 僵尸修正 {tid}：{act}")
            rep["issues"].append({"kind": "zombie_record", "severity": "high", "task": tid, "action": act})
            continue

        if age > STALE_WARN_SEC:
            rep["issues"].append({"kind": "stale_status", "severity": "low", "task": tid,
                                  "detail": f"记录已 {int(age / 60)} 分钟未更新"})

    # 隐形建造：只报告（绝不能杀，可能在跑几小时）
    if busy and not any(r.get("status") == "running" for r in rows):
        rep["issues"].append({"kind": "invisible_build", "severity": "high",
                              "detail": f"{len(procs)} 个 splat-transform 进程在跑，但 DB 无 running 记录",
                              "pids": [p["pid"] for p in procs]})

    # ③ 服务掉线（有建造进程时不动）
    for name, ok in ports.items():
        if ok:
            continue
        if busy:
            rep["issues"].append({"kind": "port_down", "severity": "high",
                                  "detail": f"{name} 未监听，但存在建造进程 ⇒ 只报告、不重启（避免打断任务）"})
            continue
        if not fix:
            rep["issues"].append({"kind": "port_down", "severity": "high",
                                  "detail": f"{name} 未监听（无建造进程）⇒ 可安全拉起"})
            rep["audit"].append(f"[DRY] 将拉起 {name}")
            continue
        try:
            act = _start_service(name)
            rep["issues"].append({"kind": "port_down", "severity": "high", "action": act})
            rep["audit"].append(f"[FIX] {act}")
        except Exception as e:  # noqa: BLE001
            rep["issues"].append({"kind": "port_down", "severity": "high",
                                  "detail": f"{name} 拉起失败：{e}"})

    # 磁盘 / 中间件（只报告）
    try:
        free_gb = shutil.disk_usage(str(ROOT)).free / (1 << 30)
        rep["info"]["disk_free_gb"] = round(free_gb, 1)
        if free_gb < DISK_WARN_GB:
            rep["issues"].append({"kind": "disk_low", "severity": "high" if free_gb < 10 else "medium",
                                  "detail": f"D 盘仅剩 {free_gb:.1f}GB"})
    except Exception:  # noqa: BLE001
        pass
    try:
        tot = 0
        if CONVERTED.is_dir():
            for t in CONVERTED.glob("*/_lod_tmp"):
                tot += sum(f.stat().st_size for f in t.rglob("*") if f.is_file())
        rep["info"]["lod_tmp_gb"] = round(tot / (1 << 30), 1)
    except Exception:  # noqa: BLE001
        pass

    _audit(rep["audit"])
    rep["healthy"] = not any(i["severity"] == "high" for i in rep["issues"])
    return rep


def main() -> int:
    try:  # Windows 控制台默认 GBK，强制 UTF-8 输出，避免中文报错
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except Exception:  # noqa: BLE001
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("--json", action="store_true", help="只输出 JSON")
    ap.add_argument("--fix", action="store_true", help="执行三类安全自修（默认只读）")
    ap.add_argument("--dry-run", action="store_true", help="显式 dry-run（与默认相同，便于 cron 表达）")
    a = ap.parse_args()
    rep = check(fix=bool(a.fix) and not a.dry_run)

    if a.json:
        print(json.dumps(rep, ensure_ascii=False))
    else:
        print(f"== 巡检 {rep['ts']}（{rep['mode']}） ==")
        print("服务: " + ", ".join(f"{k}:{v}" for k, v in rep["info"].items() if k.startswith("port_")))
        print(f"建造进程: {rep['info'].get('splat_procs', 0)} ｜ 活跃记录: {rep['info'].get('active_rows', 0)}"
              f" ｜ 磁盘: {rep['info'].get('disk_free_gb', '?')}GB ｜ _lod_tmp: {rep['info'].get('lod_tmp_gb', '?')}GB")
        if not rep["issues"]:
            print("[OK] 无异常" + ("（已执行自修模式）" if rep["mode"] == "fix" else "（只读巡检，未做任何修改）"))
        for i in rep["issues"]:
            flag = {"high": "[HIGH]", "medium": "[WARN]", "low": "[INFO]"}[i["severity"]]
            line = f"{flag} [{i['kind']}] {i.get('task') or ''} {i.get('detail') or ''} {i.get('action') or ''}"
            print(" ".join(line.split()))
        for ln in rep["audit"]:
            print("  · " + ln)
        print("JSON>> " + json.dumps({"healthy": rep["healthy"], "issues": len(rep["issues"]),
                                      "mode": rep["mode"]}, ensure_ascii=False))
    return 0 if rep["healthy"] else 1


if __name__ == "__main__":
    sys.exit(main())
