# -*- coding: utf-8 -*-
"""前端页面心跳（渲染进程崩溃检测）

为什么需要：浏览器渲染进程被 OOM/GPU 驱动杀掉时（页面显示 RESULT_CODE_KILLED「喔唷，崩溃啦」），
页内 JS **没有机会上报任何错误**——现有前端异常采集完全失明。
本模块用"心跳 + 正常离开标记"补上这条通道：
  · 页面每 15s 打一次心跳（记录 route/用户/最后在线时间）；
  · 正常关闭/跳转前发 leave 标记 clean_exit=1；
  · 巡检发现 clean_exit=0 且最后心跳超过 180s（24h 内）→ 判定"疑似渲染进程崩溃"。

边界：只存 session_id/route/last_seen，不存页面内容；写失败不影响页面。
"""
import logging
import sqlite3
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)
DB = Path(__file__).resolve().parents[3] / "backend" / "web3d.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS page_sessions (
  session_id TEXT PRIMARY KEY,
  route      TEXT,
  user_id    TEXT,
  ua         TEXT,
  started_at TEXT NOT NULL,
  last_seen  TEXT NOT NULL,
  clean_exit INTEGER DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_page_seen ON page_sessions(last_seen DESC);
"""

_inited = False


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _conn(ro: bool = False) -> sqlite3.Connection:
    if ro and DB.is_file():
        c = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=8)
    else:
        c = sqlite3.connect(str(DB), timeout=10)
    c.row_factory = sqlite3.Row
    return c


def init() -> bool:
    global _inited
    if _inited:
        return True
    if not DB.is_file():
        return False
    try:
        c = _conn()
        try:
            c.executescript(_SCHEMA)
            # 只保留 7 天
            cut = (datetime.now() - timedelta(days=7)).strftime("%Y-%m-%d %H:%M:%S")
            c.execute("DELETE FROM page_sessions WHERE last_seen < ?", (cut,))
            c.commit()
        finally:
            c.close()
        _inited = True
        return True
    except Exception as e:  # noqa: BLE001
        logger.warning("[page_heartbeat] init 失败：%s", e)
        return False


def beat(session_id: str, route: str, user_id: str = "", ua: str = "") -> bool:
    sid = (session_id or "").strip()
    if not sid:
        return False
    if not init():
        return False
    now = _now()
    try:
        c = _conn()
        try:
            c.execute(
                "INSERT INTO page_sessions(session_id,route,user_id,ua,started_at,last_seen,clean_exit)"
                " VALUES(?,?,?,?,?,?,0)"
                " ON CONFLICT(session_id) DO UPDATE SET route=excluded.route, last_seen=excluded.last_seen, clean_exit=0",
                (sid[:64], (route or "")[:200], (user_id or "")[:64], (ua or "")[:300], now, now),
            )
            c.commit()
            return True
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001
        logger.warning("[page_heartbeat] beat 失败：%s", e)
        return False


def leave(session_id: str) -> bool:
    if not init():
        return False
    try:
        c = _conn()
        try:
            c.execute("UPDATE page_sessions SET clean_exit=1, last_seen=? WHERE session_id=?",
                      (_now(), (session_id or "")[:64]))
            c.commit()
            return True
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return False


def suspects(min_age_seconds: int = 180, within_hours: int = 24, limit: int = 20,
             claim: bool = False) -> list:
    """疑似崩溃：没有正常离开标记，且最后心跳超过 min_age_seconds（仍在 within_hours 内）。

    claim=True 时把已上报的行置为 clean_exit=2（已上报），避免每轮巡检重复刷同一条。
    预览巡检（persist=false）不 claim。
    """
    if not init():
        return []
    now = time.time()
    older = datetime.fromtimestamp(now - min_age_seconds).strftime("%Y-%m-%d %H:%M:%S")
    newer = datetime.fromtimestamp(now - within_hours * 3600).strftime("%Y-%m-%d %H:%M:%S")
    try:
        c = _conn(ro=True)
        try:
            rows = c.execute(
                "SELECT * FROM page_sessions WHERE clean_exit=0 AND last_seen < ? AND last_seen >= ?"
                " ORDER BY last_seen DESC LIMIT ?", (older, newer, max(1, min(limit, 100)))
            ).fetchall()
            out = [dict(r) for r in rows]
        finally:
            c.close()
        if claim and out:
            w = _conn()
            try:
                for r in out:
                    w.execute("UPDATE page_sessions SET clean_exit=2 WHERE session_id=?", (r["session_id"],))
                w.commit()
            finally:
                w.close()
        return out
    except Exception:  # noqa: BLE001
        return []


def stats() -> dict:
    if not init():
        return {"sessions": 0, "suspects": 0}
    try:
        c = _conn(ro=True)
        try:
            return {"sessions": c.execute("SELECT COUNT(*) FROM page_sessions").fetchone()[0],
                    "suspects": len(suspects())}
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return {"sessions": 0, "suspects": 0}
