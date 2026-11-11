# -*- coding: utf-8 -*-
"""运行时自证（进程生命周期）——让"后端偷偷死了/被重启"这件事可见

为什么需要：实测一次验收中途后端进程消失（无优雅退出日志），所有监测同时失明；
现有巡检只能看到"端口没监听"，而且被新进程顶替后又变绿 —— 完全看不出"它刚重启过"。

做法（只写本表，不碰业务数据）：
  · 启动时 `mark_startup()`：boot_count+1，记 started_at/pid；若上次没有 clean_exit_at
    （或 clean 早于上次启动）→ 判定**非正常退出**，写 unclean_restart_at。
  · 关闭时 `mark_clean_shutdown()`：写 clean_exit_at。
  · 巡检 `backend_restart`：启动 10 分钟内 → low（"刚启动"）；发现未上报过的 unclean → medium，
    且只上报一次（`claim_unclean_report`），避免刷屏。
"""
import logging
import os
import sqlite3
import time
from datetime import datetime
from pathlib import Path

logger = logging.getLogger(__name__)

DB = Path(__file__).resolve().parents[3] / "backend" / "web3d.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS runtime_meta (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at TEXT
);
"""


def _conn(ro: bool = False) -> sqlite3.Connection:
    if ro and DB.is_file():
        c = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=8)
    else:
        c = sqlite3.connect(str(DB), timeout=10)
    c.row_factory = sqlite3.Row
    return c


def init() -> bool:
    if not DB.is_file():
        return False
    try:
        c = _conn()
        try:
            c.executescript(_SCHEMA)
            c.commit()
        finally:
            c.close()
        return True
    except Exception as e:  # noqa: BLE001
        logger.warning("[runtime_meta] init 失败：%s", e)
        return False


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _get(c: sqlite3.Connection, key: str) -> str | None:
    r = c.execute("SELECT value FROM runtime_meta WHERE key=?", (key,)).fetchone()
    return r["value"] if r else None


def _set(c: sqlite3.Connection, key: str, value: str) -> None:
    c.execute("INSERT INTO runtime_meta(key, value, updated_at) VALUES(?,?,?)"
              " ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at",
              (key, value, _now()))


def mark_startup() -> dict:
    """进程启动时调用：计数、判定是否非正常退出。失败不影响启动。"""
    out = {"boot_count": 0, "started_at": _now(), "unclean": False}
    try:
        if not init():
            return out
        c = _conn()
        try:
            prev_started = _get(c, "started_at")
            clean_exit = _get(c, "clean_exit_at")
            try:
                boot = int(_get(c, "boot_count") or 0) + 1
            except Exception:  # noqa: BLE001
                boot = 1
            # 上次启动过、但没有"晚于该次启动"的优雅关闭 → 非正常退出
            unclean = bool(prev_started) and (not clean_exit or clean_exit < prev_started)
            _set(c, "boot_count", str(boot))
            _set(c, "started_at", out["started_at"])
            _set(c, "pid", str(os.getpid()))
            _set(c, "clean_exit_at", "")
            if unclean:
                _set(c, "unclean_restart_at", out["started_at"])
                _set(c, "unclean_reported_at", "")
            c.commit()
            out.update({"boot_count": boot, "unclean": unclean})
            logger.info(f"[runtime] 启动 #%s pid=%s%s", boot, os.getpid(), "（上次为非正常退出）" if unclean else "")
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001
        logger.warning("[runtime_meta] mark_startup 失败：%s", e)
    return out


def mark_clean_shutdown() -> None:
    try:
        if not init():
            return
        c = _conn()
        try:
            _set(c, "clean_exit_at", _now())
            c.commit()
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001
        logger.warning("[runtime_meta] mark_clean_shutdown 失败：%s", e)


def info() -> dict:
    """当前进程自证信息（uptime 以 started_at 计算）。"""
    out = {"started_at": None, "boot_count": 0, "uptime_s": 0, "pid": None,
           "unclean_restart_at": None}
    try:
        if not init():
            return out
        c = _conn(ro=True)
        try:
            started = _get(c, "started_at") or ""
            out["started_at"] = started or None
            out["pid"] = _get(c, "pid")
            try:
                out["boot_count"] = int(_get(c, "boot_count") or 0)
            except Exception:  # noqa: BLE001
                out["boot_count"] = 0
            out["unclean_restart_at"] = (_get(c, "unclean_restart_at") or None)
            if started:
                try:
                    dt = datetime.strptime(started, "%Y-%m-%d %H:%M:%S")
                    out["uptime_s"] = max(0, int(time.time() - dt.timestamp()))
                except Exception:  # noqa: BLE001
                    out["uptime_s"] = 0
            return out
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return out


def claim_unclean_report(claim: bool = True) -> dict | None:
    """取出"未上报过"的非正常退出事件（一次只报一次）。"""
    try:
        if not init():
            return None
        c = _conn()
        try:
            at = _get(c, "unclean_restart_at") or ""
            reported = _get(c, "unclean_reported_at") or ""
            if not at or (reported and reported >= at):
                return None
            if claim:
                _set(c, "unclean_reported_at", _now())
                c.commit()
            return {"at": at, "boot_count": int(_get(c, "boot_count") or 0)}
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001
        logger.warning("[runtime_meta] claim_unclean_report 失败：%s", e)
        return None
