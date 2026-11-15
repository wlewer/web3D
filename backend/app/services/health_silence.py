# -*- coding: utf-8 -*-
"""巡检事件规则：静默（silence）+ 根因抑制（inhibition）

对标 Alertmanager / Nightingale 的两个必备件（v1.2 §3），补上 v1.2 设计里已定但未实现的部分：

  · **静默**：按 kind（问题类型）/ scope（功能域）/ fingerprint（具体对象）压噪，
    **必须带到期时间**（最长 30 天），到期自动恢复；所有建立/解除/到期都留痕（ended_reason）。
    —— 不做"永久静音"，否则等于把问题藏起来。
  · **抑制**：根因存在时，抑制必然连带的派生结论（例：DB 连不上时，"表缺失"不可信；
    tsc 超时时，"类型错误"不可判定）。被抑制的条目**不删除、不隐藏**，只标注 inhibited_by 且不计入状态色。

纪律：
  · 只读巡检结果做标注，不改任何业务数据；
  · 规则库坏了（表损坏/读写失败）就整体跳过并留一行日志，绝不影响巡检本身；
  · 到期恢复是"计算 + 落痕"，不是删除规则历史（可回溯谁在什么时候静默了什么）。
"""
import logging
import sqlite3
import time
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

DB = Path(__file__).resolve().parents[3] / "backend" / "web3d.db"

MAX_HOURS = 24 * 30          # 最长 30 天：不允许"永久静音"
TARGET_TYPES = ("kind", "scope", "fingerprint")

_SCHEMA = """
CREATE TABLE IF NOT EXISTS health_silences (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  target_type  TEXT NOT NULL,          -- kind | scope | fingerprint
  target       TEXT NOT NULL,
  reason       TEXT,
  created_by   TEXT,
  created_at   TEXT NOT NULL,
  expires_at   TEXT NOT NULL,
  revoked_at   TEXT,
  ended_reason TEXT                    -- expired | revoked
);
CREATE INDEX IF NOT EXISTS ix_hs_expires ON health_silences(expires_at);
"""

# 根因 → 必然连带、不应单独报警的派生问题类型（kind 级）
INHIBITIONS: dict[str, set[str]] = {
    # 库都连不上时，"表缺失/字段缺失"这类结论不可信（大概率是连不上导致的空结果）
    "db_unreachable": {"db_missing"},
    # tsc 超时说明根本没跑完，不能据此断定有类型错误
    "tsc_timeout": {"tsc_error"},
}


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
        logger.warning("[health_silence] init 失败：%s", e)
        return False


def _now() -> datetime:
    return datetime.now()


def _fmt(dt: datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def fingerprint_of(issue: dict) -> str:
    """与台账一致的指纹：check | kind | subject。"""
    return "|".join([str(issue.get("check") or ""), str(issue.get("kind") or ""),
                     str(issue.get("subject") or "")])


def add(target_type: str, target: str, hours: int = 24, reason: str = "",
        created_by: str = "") -> dict:
    """新建静默规则（必须带到期时间，最长 30 天）。返回规则 dict；失败抛 ValueError/False。"""
    if target_type not in TARGET_TYPES:
        raise ValueError(f"target_type 只能是 {TARGET_TYPES}")
    target = (target or "").strip()
    if not target:
        raise ValueError("target 不能为空")
    h = max(1, min(int(hours or 24), MAX_HOURS))
    if not init():
        raise RuntimeError("规则库不可用")
    now = _now()
    expires = now + timedelta(hours=h)
    c = _conn()
    try:
        cur = c.execute(
            "INSERT INTO health_silences(target_type, target, reason, created_by, created_at, expires_at)"
            " VALUES(?,?,?,?,?,?)",
            (target_type, target[:200], (reason or "")[:300], (created_by or "")[:64], _fmt(now), _fmt(expires)),
        )
        c.commit()
        rid = cur.lastrowid
    finally:
        c.close()
    logger.info("[health_silence] 新增静默 #%s %s=%s %sh by %s", rid, target_type, target, h, created_by or "-")
    return {"id": rid, "target_type": target_type, "target": target, "reason": reason,
            "created_by": created_by, "created_at": _fmt(now), "expires_at": _fmt(expires)}


def revoke(sid: int, by: str = "", reason: str = "manual") -> bool:
    """手动解除（保留历史，不删除行）。"""
    if not init():
        return False
    c = _conn()
    try:
        cur = c.execute(
            "UPDATE health_silences SET revoked_at=?, ended_reason=? WHERE id=? AND revoked_at IS NULL",
            (_fmt(_now()), reason, int(sid)))
        c.commit()
        return bool(cur.rowcount)
    finally:
        c.close()


def sweep() -> int:
    """把已到期的规则标为 expired（自动恢复）并留痕，返回本次到期条数。"""
    if not init():
        return 0
    now = _fmt(_now())
    c = _conn()
    try:
        cur = c.execute(
            "UPDATE health_silences SET revoked_at=?, ended_reason='expired'"
            " WHERE revoked_at IS NULL AND expires_at<=?", (now, now))
        c.commit()
        n = cur.rowcount or 0
        if n:
            logger.info("[health_silence] %s 条静默到期，已自动恢复", n)
        return n
    finally:
        c.close()


def active() -> list:
    """当前生效的规则（未撤销且未到期）。"""
    if not init():
        return []
    now = _fmt(_now())
    c = _conn(ro=True)
    try:
        return [dict(r) for r in c.execute(
            "SELECT * FROM health_silences WHERE revoked_at IS NULL AND expires_at>?"
            " ORDER BY id DESC", (now,))]
    except Exception:  # noqa: BLE001
        return []
    finally:
        c.close()


def history(limit: int = 100) -> list:
    if not init():
        return []
    c = _conn(ro=True)
    try:
        return [dict(r) for r in c.execute(
            "SELECT * FROM health_silences ORDER BY id DESC LIMIT ?", (max(1, min(int(limit), 500)),))]
    except Exception:  # noqa: BLE001
        return []
    finally:
        c.close()


def _match(issue: dict, rule: dict) -> bool:
    t, tgt = rule.get("target_type"), rule.get("target") or ""
    if t == "kind":
        return issue.get("kind") == tgt
    if t == "scope":
        return issue.get("scope") == tgt
    if t == "fingerprint":
        return fingerprint_of(issue) == tgt
    return False


def apply_inhibition(issues: list) -> dict:
    """根因存在时，给派生问题打 `inhibited_by`（不删除、不隐藏）。"""
    present = {i.get("kind") for i in issues}
    applied = {}
    for root, deps in INHIBITIONS.items():
        if root not in present:
            continue
        for i in issues:
            if i.get("kind") in deps and i.get("kind") != root:
                i["inhibited_by"] = root
                applied[root] = applied.get(root, 0) + 1
    return applied


def apply_rules(issues: list) -> dict:
    """一次性应用静默 + 抑制，就地标注；返回统计（供报告/UI 如实披露）。"""
    stats = {"silenced": 0, "inhibited": 0, "expired_now": 0, "inhibit_rules": {}}
    try:
        stats["expired_now"] = sweep()
        rules = active()
        for i in issues:
            for r in rules:
                if _match(i, r):
                    i["silenced"] = True
                    i["silence_id"] = r["id"]
                    i["silence_until"] = r["expires_at"]
                    i["silence_reason"] = r.get("reason") or ""
                    stats["silenced"] += 1
                    break
        applied = apply_inhibition(issues)
        stats["inhibit_rules"] = applied
        stats["inhibited"] = sum(applied.values())
    except Exception as e:  # noqa: BLE001 —— 规则库坏了也绝不能影响巡检
        logger.warning("[health_silence] 应用规则失败（本次按未静默处理）：%s", e)
    return stats
