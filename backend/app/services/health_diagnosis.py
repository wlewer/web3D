# -*- coding: utf-8 -*-
"""诊断卡（AI 结论留存）——让"诊断"不只是一次性对话

为什么需要：AI 助手能定位问题，但结论随会话消失，台账里看不到"这条问题上次是怎么判断的、
建议怎么处理、谁给的结论"。本模块把结论按**问题指纹**（check|kind|subject）落库：

  · 只存结论，不存原始对话/密钥（summary/root_cause 截断，actions ≤20 条）；
  · 归属明确：source=ai|manual、model、created_by、created_at；
  · 与台账一致：同一指纹可以有多张卡（时间线），最新一张用于展示；
  · 写失败只记日志，绝不阻塞调用方。

边界：不触发任何修复动作，不改巡检结果；只是"结论的知识层"。
"""
import json
import logging
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

DB = Path(__file__).resolve().parents[3] / "backend" / "web3d.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS health_diagnoses (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT NOT NULL,          -- check|kind|subject（与台账/静默同口径）
  check_name  TEXT,
  kind        TEXT,
  subject     TEXT,
  title       TEXT,
  summary     TEXT NOT NULL,
  root_cause  TEXT,
  actions     TEXT,                   -- JSON 数组（建议步骤）
  confidence  TEXT,                   -- high | medium | low
  source      TEXT DEFAULT 'ai',      -- ai | manual
  model       TEXT,
  created_by  TEXT,
  created_at  TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_hd_fp ON health_diagnoses(fingerprint);
CREATE INDEX IF NOT EXISTS ix_hd_ts ON health_diagnoses(created_at);
"""

MAX_ACTIONS = 20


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
        logger.warning("[health_diagnosis] init 失败：%s", e)
        return False


def fingerprint_of(check: str, kind: str, subject: Optional[str]) -> str:
    return "|".join([str(check or ""), str(kind or ""), str(subject or "")])


def add(*, fingerprint: str, summary: str, check_name: str = "", kind: str = "",
        subject: Optional[str] = None, title: str = "", root_cause: str = "",
        actions: Optional[list] = None, confidence: str = "medium",
        source: str = "ai", model: str = "", created_by: str = "") -> dict:
    """写入一张诊断卡。summary 必填；actions 截断到 20 条、每条 300 字。"""
    fp = (fingerprint or "").strip()
    if not fp:
        raise ValueError("fingerprint 不能为空")
    s = (summary or "").strip()
    if not s:
        raise ValueError("summary 不能为空")
    conf = confidence if confidence in ("high", "medium", "low") else "medium"
    acts = [str(a)[:300] for a in (actions or [])][:MAX_ACTIONS]
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    if not init():
        raise RuntimeError("诊断卡库不可用")
    c = _conn()
    try:
        cur = c.execute(
            "INSERT INTO health_diagnoses(fingerprint, check_name, kind, subject, title, summary,"
            " root_cause, actions, confidence, source, model, created_by, created_at)"
            " VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (fp[:300], (check_name or "")[:128], (kind or "")[:128], (subject or "")[:300],
             (title or "")[:200], s[:4000], (root_cause or "")[:2000],
             json.dumps(acts, ensure_ascii=False), conf, (source or "ai")[:16],
             (model or "")[:128], (created_by or "")[:64], now),
        )
        c.commit()
        rid = cur.lastrowid
        # 同一指纹最多保留 50 张（防无限增长），保留最新
        c.execute("DELETE FROM health_diagnoses WHERE fingerprint=? AND id NOT IN "
                  "(SELECT id FROM health_diagnoses WHERE fingerprint=? ORDER BY id DESC LIMIT 50)",
                  (fp, fp))
        c.commit()
    finally:
        c.close()
    logger.info("[health_diagnosis] 新增诊断卡 #%s fp=%s", rid, fp)
    return {"id": rid, "fingerprint": fp, "summary": s, "created_at": now}


def _row_to_dict(r: sqlite3.Row) -> dict:
    d = dict(r)
    try:
        d["actions"] = json.loads(d.get("actions") or "[]")
    except Exception:  # noqa: BLE001
        d["actions"] = []
    return d


def list_for(fingerprint: str, limit: int = 20) -> list:
    if not init():
        return []
    try:
        c = _conn(ro=True)
        try:
            return [_row_to_dict(r) for r in c.execute(
                "SELECT * FROM health_diagnoses WHERE fingerprint=? ORDER BY id DESC LIMIT ?",
                (fingerprint, max(1, min(int(limit), 50))))]
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return []


def counts_by_fingerprint(fps: list) -> dict:
    """给列表用：一次查出多个指纹各有多少张诊断卡（避免 N+1）。"""
    if not fps or not init():
        return {}
    try:
        c = _conn(ro=True)
        try:
            marks = ",".join("?" * len(fps))
            rows = c.execute(f"SELECT fingerprint, COUNT(*) n FROM health_diagnoses"
                             f" WHERE fingerprint IN ({marks}) GROUP BY fingerprint", tuple(fps))
            return {r["fingerprint"]: r["n"] for r in rows}
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return {}


def recent(limit: int = 30) -> list:
    if not init():
        return []
    try:
        c = _conn(ro=True)
        try:
            return [_row_to_dict(r) for r in c.execute(
                "SELECT * FROM health_diagnoses ORDER BY id DESC LIMIT ?",
                (max(1, min(int(limit), 100)),))]
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return []
