# -*- coding: utf-8 -*-
"""孤儿进程治理：只清理「父进程已死」的自家子进程，绝不误伤用户程序与定时任务。

背景（2026-11-13 用户反馈）：转换/生成失败、后端重启或探针脚本异常退出后，Windows 上
splat-transform 子进程 / headless Chrome 不会随父进程一起退出，会在后台继续占内存与 GPU，
表现为"任务早失败了，进程还在"。

判定（严格、可解释）：
  · 候选：splat-transform CLI、仓库内脚本（node/python）、带 --headless 的 Playwright Chrome；
  · 孤儿：父进程 PID 已不存在（或 ppid=0），且存活时间 ≥ 60s；
  · **绝不**处理：父进程还活着的子进程（含正在跑的定时任务/建造）、普通 Chrome/Edge（无 --headless）。
处置：kill 进程树（先子后父），失败逐条记录；从不触碰文件。
"""
import logging
import os
import threading
import time
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

ROOT = Path(__file__).resolve().parents[3]
REPO = str(ROOT).lower()
MIN_AGE_SEC = 60
HEADLESS_MARK = "--headless"
PLAYWRIGHT_PROFILE = "playwright_chromiumdev_profile"
CONVERT_MARKS = ("splat-transform", "splat_transform")


def _psutil():
    try:
        import psutil  # noqa: PLC0415 —— 可选依赖；缺失时退化为"不处理"并如实记日志
        return psutil
    except Exception:  # noqa: BLE001
        return None


def classify(procs: list, live: set, repo: str = REPO, now: Optional[float] = None,
             min_age_sec: Optional[int] = None) -> list:
    """纯函数（可单测）：从进程快照里挑出可清理的孤儿。

    procs: [{pid, ppid, name, cmd, create_time, rss}]
    live : 当前存活 pid 集合
    """
    now = now or time.time()
    min_age_sec = MIN_AGE_SEC if min_age_sec is None else min_age_sec
    out = []
    for p in procs:
        name = str(p.get("name") or "").lower()
        cmd = str(p.get("cmd") or "")
        low = cmd.lower()
        # 普通浏览器绝不动（不带头 --headless 的 chrome/msedge 都跳过）
        is_headless = HEADLESS_MARK in low
        if name in ("chrome.exe", "msedge.exe") and not is_headless:
            continue
        candidate = False
        reason = ""
        if any(m in low for m in CONVERT_MARKS):
            candidate, reason = True, "转换 CLI（splat-transform）"
        elif is_headless and PLAYWRIGHT_PROFILE in low:
            candidate, reason = True, "探针 headless Chrome"
        elif repo in low and name in ("node.exe", "python.exe", "pythonw.exe") and not is_headless:
            candidate, reason = True, "仓库脚本子进程"
        if not candidate:
            continue
        try:
            age = now - float(p.get("create_time") or now)
        except (TypeError, ValueError):
            age = 0
        if age < min_age_sec:
            continue
        ppid = int(p.get("ppid") or 0)
        if ppid in live:
            continue                       # 父进程还活着 ⇒ 正在跑，绝不碰
        out.append({"pid": int(p["pid"]), "name": name, "ppid": ppid,
                    "age_min": round(age / 60, 1),
                    "mb": round(float(p.get("rss") or 0) / 1048576, 1),
                    "reason": f"{reason}，父进程(pid={ppid})已退出"})
    return out


# 只对这些进程取命令行（Windows 上 cmdline 最贵，全量取实测 6.4s；预筛后 ~0.1-0.3s）
CANDIDATE_NAMES = {"chrome.exe", "msedge.exe", "node.exe", "python.exe", "pythonw.exe", "splat-transform.exe"}


def scan_orphans() -> list:
    """扫描孤儿进程。性能：先按进程名预筛，只对候选取 cmdline（避免全量枚举拖慢巡检）。"""
    ps = _psutil()
    if ps is None:
        logger.warning("[proc_guard] 未安装 psutil，跳过孤儿进程扫描（pip install psutil）")
        return []
    if os.environ.get("PROC_GUARD", "1") == "0":
        return []                      # 开发期可通过 PROC_GUARD=0 完全关闭
    procs = []
    try:
        live = set(ps.pids())
        for p in ps.process_iter(["pid", "ppid", "name"]):
            try:
                info = p.info
                name = str(info.get("name") or "").lower()
                if name not in CANDIDATE_NAMES:
                    continue
                cmd = " ".join(p.cmdline() or [])
                low = cmd.lower()
                # 快速跳过明显无关的候选（不读内存信息）
                if not any(m in low for m in CONVERT_MARKS) and PLAYWRIGHT_PROFILE not in low                         and REPO not in low:
                    continue
                mem = p.memory_info()
                procs.append({"pid": info["pid"], "ppid": info.get("ppid") or 0,
                              "name": name, "cmd": cmd,
                              "create_time": p.create_time() or 0,
                              "rss": getattr(mem, "rss", 0) if mem else 0})
            except (ps.NoSuchProcess, ps.AccessDenied, ps.ZombieProcess):
                continue
    except Exception as e:  # noqa: BLE001
        logger.warning("[proc_guard] 进程枚举失败：%s", e)
        return []
    return classify(procs, live)


def kill_orphans(items: list) -> tuple:
    """杀进程树（先子后父）。返回 (成功数, 失败明细)。"""
    ps = _psutil()
    if ps is None:
        return 0, [{"pid": i["pid"], "error": "psutil 缺失"}]
    ok, failed = 0, []
    for it in items:
        try:
            proc = ps.Process(it["pid"])
            for child in proc.children(recursive=True):
                try:
                    child.kill()
                except (ps.NoSuchProcess, ps.AccessDenied):
                    pass
            proc.kill()
            proc.wait(timeout=5)
            ok += 1
        except ps.NoSuchProcess:
            ok += 1                     # 已经自己退出
        except Exception as e:  # noqa: BLE001
            failed.append({"pid": it["pid"], "error": f"{type(e).__name__}: {e}"[:120]})
    return ok, failed


def sweep(reason: str = "startup") -> dict:
    """扫描并清理孤儿；返回摘要（含 ok/失败明细，便于审计）。"""
    items = scan_orphans()
    if not items:
        return {"found": 0, "killed": 0, "freed_mb": 0, "failed": [], "reason": reason}
    ok, failed = kill_orphans(items)
    freed = sum(i["mb"] for i in items) if ok else 0
    logger.info("[proc_guard] %s 清理孤儿进程 %s/%s 个，约 %.0fMB", reason, ok, len(items), freed)
    for i in items:
        logger.info("[proc_guard]   pid=%s %.1fMB %s", i["pid"], i["mb"], i["reason"])
    return {"found": len(items), "killed": ok, "freed_mb": round(freed, 1),
            "failed": failed, "reason": reason, "items": items}


def startup_sweep(delay: float = 15.0) -> None:
    """后端启动后台扫一遍（延迟执行，避免与应用初始化抢资源）。只跑一次。"""
    def _run():
        time.sleep(delay)
        try:
            r = sweep("startup")
            if r["found"]:
                try:
                    from app.services.platform_health import audit
                    audit([f"[FIX] 启动孤儿进程清理：{r['killed']}/{r['found']} 个，释放 {r['freed_mb']}MB"])
                except Exception:  # noqa: BLE001
                    pass
        except Exception as e:  # noqa: BLE001
            logger.warning("[proc_guard] 启动清理异常：%s", e)

    threading.Thread(target=_run, daemon=True, name="proc-guard-sweep").start()
