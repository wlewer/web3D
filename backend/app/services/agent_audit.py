# -*- coding: utf-8 -*-
"""智能体工具调用审计（唯一真源 · 审计闭环）

为什么单独一张表：`audit_logs` 是业务侧通用审计；智能体需要**工具级轨迹**——
谁（用户/租户）、在哪个平面、调了哪个工具、风险级别、参数摘要、结果摘要、耗时、是否降级。

设计要点：
  · **只存摘要，不存原文**：参数/结果均脱敏 + 截断（防密钥/大对象入库）；
  · **绝不阻塞业务**：写失败只记日志，不抛给调用方；
  · **可追溯**：session_id 串联一次对话的全部工具调用，支持按工具/时间统计。
"""
import json
import logging
import re
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

DB = Path(__file__).resolve().parents[3] / "backend" / "web3d.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS agent_tool_calls (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  ts           TEXT NOT NULL,
  session_id   TEXT,
  user_id      TEXT,
  actor        TEXT,           -- user | ai | system | mcp
  plane        TEXT,           -- admin | user | mobile
  tool         TEXT NOT NULL,
  risk         TEXT,           -- read | write | destructive
  ok           INTEGER DEFAULT 0,
  error        TEXT,
  duration_ms  INTEGER DEFAULT 0,
  args_digest  TEXT,
  result_digest TEXT,
  fallback_from TEXT,
  created_at   TEXT DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS ix_agent_tool_ts ON agent_tool_calls(ts);
CREATE INDEX IF NOT EXISTS ix_agent_tool_session ON agent_tool_calls(session_id);
CREATE INDEX IF NOT EXISTS ix_agent_tool_name ON agent_tool_calls(tool);
"""

_SECRET_KEY = re.compile(r"(api[_-]?key|token|secret|password|authorization|cookie)", re.I)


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
        logger.warning("[agent_audit] init 失败：%s", e)
        return False


def digest(obj, limit: int = 320) -> str:
    """把任意参数/结果变成"脱敏摘要"：屏蔽敏感键 + 截断。"""
    try:
        if obj is None:
            return ""
        if not isinstance(obj, str):
            obj = json.dumps(obj, ensure_ascii=False, default=str)
        # 简单脱敏：key 附近的值替换为 ***
        obj = re.sub(
            r'("?(?:%s)"?\s*[:=]\s*)("[^"]*"|[^\s,}]+)' % _SECRET_KEY.pattern,
            r'\1"***"', obj, flags=re.I)
        obj = re.sub(r"(Bearer\s+)[A-Za-z0-9._\-]+", r"\1***", obj)
        return obj[:limit]
    except Exception:  # noqa: BLE001
        return "<unserializable>"


def record_batch(items: list, *, session_id: Optional[str] = None,
                 user_id: Optional[str] = None, actor: str = "ai",
                 plane: str = "admin") -> int:
    """批量写入工具调用（失败不抛，返回实际写入条数）。"""
    if not items or not init():
        return 0
    rows = []
    now = datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
    for it in items[:200]:
        if not isinstance(it, dict) or not it.get("tool"):
            continue
        try:
            dur = int(it.get("duration_ms") or 0)
        except (TypeError, ValueError):
            dur = 0
        rows.append((
            it.get("ts") or now,
            str(it.get("session_id") or session_id or "")[:64],
            str(it.get("user_id") or user_id or "")[:64],
            str(it.get("actor") or actor)[:16],
            str(it.get("plane") or plane)[:16],
            str(it.get("tool"))[:128],
            str(it.get("risk") or "")[:16],
            1 if it.get("ok") else 0,
            (str(it.get("error"))[:300] if it.get("error") else None),
            dur,
            it.get("args_digest") or digest(it.get("args")),
            it.get("result_digest") or digest(it.get("result")),
            (str(it.get("fallback_from"))[:128] if it.get("fallback_from") else None),
        ))
    if not rows:
        return 0
    try:
        c = _conn()
        try:
            c.executemany(
                "INSERT INTO agent_tool_calls(ts, session_id, user_id, actor, plane, tool, risk,"
                " ok, error, duration_ms, args_digest, result_digest, fallback_from)"
                " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)", rows)
            c.commit()
            # 只留最近 20000 条，防无限增长
            c.execute("DELETE FROM agent_tool_calls WHERE id NOT IN "
                      "(SELECT id FROM agent_tool_calls ORDER BY id DESC LIMIT 20000)")
            c.commit()
            return len(rows)
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001 —— 审计失败绝不影响业务
        logger.warning("[agent_audit] 写入失败：%s", e)
        return 0


def list_calls(limit: int = 100, session_id: Optional[str] = None,
               tool: Optional[str] = None, only_error: bool = False) -> list:
    if not init():
        return []
    n = max(1, min(int(limit or 100), 500))
    where, args = [], []
    if session_id:
        where.append("session_id=?"); args.append(session_id)
    if tool:
        where.append("tool=?"); args.append(tool)
    if only_error:
        where.append("ok=0")
    sql = "SELECT * FROM agent_tool_calls"
    if where:
        sql += " WHERE " + " AND ".join(where)
    sql += " ORDER BY id DESC LIMIT ?"
    args.append(n)
    try:
        c = _conn(ro=True)
        try:
            return [dict(r) for r in c.execute(sql, tuple(args))]
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return []


def stats(hours: int = 24) -> dict:
    """审计概览：总量/成功率/平均耗时/Top 工具/降级次数。"""
    if not init():
        return {"total": 0, "ok": 0, "error": 0, "avg_ms": 0, "top_tools": [], "fallbacks": 0}
    since = datetime.utcfromtimestamp(time.time() - max(1, hours) * 3600).strftime("%Y-%m-%d %H:%M:%S")
    try:
        c = _conn(ro=True)
        try:
            row = c.execute(
                "SELECT COUNT(*) total, SUM(ok) ok, SUM(1-ok) err,"
                " CAST(AVG(duration_ms) AS INTEGER) avg_ms,"
                " SUM(CASE WHEN fallback_from IS NOT NULL AND fallback_from!='' THEN 1 ELSE 0 END) fb"
                " FROM agent_tool_calls WHERE ts>=?", (since,)).fetchone()
            top = [dict(r) for r in c.execute(
                "SELECT tool, COUNT(*) n, SUM(ok) ok FROM agent_tool_calls WHERE ts>=?"
                " GROUP BY tool ORDER BY n DESC LIMIT 8", (since,))]
            return {"total": int(row["total"] or 0), "ok": int(row["ok"] or 0),
                    "error": int(row["err"] or 0), "avg_ms": int(row["avg_ms"] or 0),
                    "top_tools": top, "fallbacks": int(row["fb"] or 0)}
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return {"total": 0, "ok": 0, "error": 0, "avg_ms": 0, "top_tools": [], "fallbacks": 0}
