# -*- coding: utf-8 -*-
"""问题生命周期台账（把"巡检"升级成"可观测"的核心分析层）。

借鉴成熟可观测/告警系统（Prometheus AlertManager / Sentry / Uptime）的做法：
把每次巡检发现的问题按 **指纹(fingerprint)** 归并成一条持续演化的"事件"，而不是孤立快照：

  fingerprint = check | kind | subject   （同一检查项、同一类问题、同一对象 = 同一条）

每条事件维护：
  · first_seen  首次发现时间
  · last_seen   最近一次仍观察到的时间
  · occurrences 累计被观察到次数（跨多次巡检）
  · status      new（本轮首次出现）→ ongoing（持续存在）→ resolved（本轮跑了该检查项却没再出现）

为什么"只对 checks_run 内的项判恢复"：
  局部/定向巡检（scope= 或 kinds=）不会跑到全部检查项；若不加这层约束，
  一次"只查 pipeline"的巡检会把 frontend 的现存问题误标成 resolved（假恢复）。
  ⇒ 恢复判定只在"本次确实评估过"的检查项范围内进行。

与 platform_health 的关系：run_checks(persist=True) 落库前调用 reconcile(rep)，
它会**就地给 rep["issues"] 富化** lifecycle/first_seen/occurrences/is_new，
再交给 health_store.save_run 存进 issues_json，前端据此显示"新/持续/已恢复"。

安全：纯记账（写 health_issue_states 表），不改任何业务数据；异常被上层吞掉不影响巡检。
"""
import json
import sqlite3
from datetime import datetime
from typing import Optional

from app.services import health_store as _hs

DB = _hs.DB

_SCHEMA = """
CREATE TABLE IF NOT EXISTS health_issue_states (
  fingerprint  TEXT PRIMARY KEY,
  check_name   TEXT,
  scope        TEXT,
  kind         TEXT,
  subject      TEXT,
  severity     TEXT,
  detail       TEXT,
  first_seen   TEXT,
  last_seen    TEXT,
  occurrences  INTEGER DEFAULT 1,
  status       TEXT DEFAULT 'new'      -- new | ongoing | resolved
);
"""


def _conn() -> sqlite3.Connection:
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
    except Exception:  # noqa: BLE001
        return False


def _fingerprint(it: dict) -> str:
    return "|".join([str(it.get("check") or ""), str(it.get("kind") or ""), str(it.get("subject") or "")])


def reconcile(rep: dict) -> dict:
    """把一次巡检结果并入台账；就地富化 rep['issues'] 的生命周期字段。返回本轮汇总。"""
    if not init():
        return {"new": 0, "ongoing": 0, "resolved": 0, "stored": False}
    now = rep.get("ts") or datetime.utcnow().strftime("%Y-%m-%d %H:%M:%S")
    checks_run = set(rep.get("checks_run") or [])
    summary = {"new": 0, "ongoing": 0, "resolved": 0, "unverified": 0, "stored": True}
    c = _conn()
    try:
        seen_fps: set = set()
        for it in rep.get("issues") or []:
            fp = _fingerprint(it)
            seen_fps.add(fp)
            row = c.execute("SELECT first_seen, occurrences FROM health_issue_states WHERE fingerprint=?",
                            (fp,)).fetchone()
            if row is None:
                c.execute(
                    "INSERT INTO health_issue_states(fingerprint, check_name, scope, kind, subject,"
                    " severity, detail, first_seen, last_seen, occurrences, status)"
                    " VALUES(?,?,?,?,?,?,?,?,?,1,'new')",
                    (fp, it.get("check"), it.get("scope"), it.get("kind"), it.get("subject"),
                     it.get("severity"), it.get("detail"), now, now),
                )
                it["lifecycle"] = "new"
                it["first_seen"] = now
                it["occurrences"] = 1
                it["is_new"] = True
                summary["new"] += 1
            else:
                occ = int(row["occurrences"] or 0) + 1
                c.execute(
                    "UPDATE health_issue_states SET last_seen=?, occurrences=?, severity=?, detail=?,"
                    " status='ongoing' WHERE fingerprint=?",
                    (now, occ, it.get("severity"), it.get("detail"), fp),
                )
                it["lifecycle"] = "ongoing"
                it["first_seen"] = row["first_seen"]
                it["occurrences"] = occ
                it["is_new"] = False
                summary["ongoing"] += 1

        # ★ 2026-11-14：本次**没跑**的检查项（如 full_scan/only_deep）不能一直算"未处理"。
        #   把它们的活跃记录置为 unverified（待复核）——仪表盘不再把"没复核"当成"仍未解决"；
        #   该检查下次真正跑过时：仍出现→ongoing，未出现→resolved。
        # ★ 2026-11-23：**定向巡检**（scope/kinds）不执行降级——否则一次定向复核会把全库
        #   活跃问题翻成 unverified，用户看到状态乱跳。只有全量巡检才有资格判定"没跑到"。
        if checks_run and not rep.get("targeted"):
            qmarks0 = ",".join("?" * len(checks_run))
            unv = c.execute(
                f"UPDATE health_issue_states SET status='unverified'"
                f" WHERE status IN ('new','ongoing') AND check_name NOT IN ({qmarks0})",
                tuple(checks_run),
            ).rowcount
            if unv:
                summary["unverified"] = unv

        # 恢复判定：本次确实跑过的检查项里，"活跃(new/ongoing)或待复核(unverified)"却没再出现 → resolved
        #   ★ 2026-11-23：把 unverified 也纳入恢复判定——否则检查补跑后问题确实消失了，
        #     台账仍永远停在"未验证"（实测 route_shadow 高危 unverified 挂了 12 天无人闭环）。
        if checks_run:
            qmarks = ",".join("?" * len(checks_run))
            active = c.execute(
                f"SELECT fingerprint, check_name FROM health_issue_states"
                f" WHERE status IN ('new','ongoing','unverified') AND check_name IN ({qmarks})",
                tuple(checks_run),
            ).fetchall()
            for r in active:
                if r["fingerprint"] not in seen_fps:
                    c.execute("UPDATE health_issue_states SET status='resolved' WHERE fingerprint=?",
                              (r["fingerprint"],))
                    summary["resolved"] += 1
        c.commit()
    except Exception:  # noqa: BLE001
        try:
            c.rollback()
        except Exception:  # noqa: BLE001
            pass
        summary["stored"] = False
    finally:
        c.close()
    rep["lifecycle_summary"] = summary
    return summary


def list_states(status: Optional[str] = None, limit: int = 200) -> list:
    """问题台账（默认按 最近活跃 排序）。status 可过滤 new/ongoing/resolved。"""
    if not init():
        return []
    n = max(1, min(int(limit or 200), 1000))
    try:
        c = _conn()
        try:
            if status in ("new", "ongoing", "resolved"):
                rows = c.execute(
                    "SELECT * FROM health_issue_states WHERE status=? ORDER BY last_seen DESC LIMIT ?",
                    (status, n)).fetchall()
            else:
                rows = c.execute(
                    "SELECT * FROM health_issue_states ORDER BY"
                    " CASE status WHEN 'new' THEN 0 WHEN 'ongoing' THEN 1 ELSE 2 END,"
                    " last_seen DESC LIMIT ?", (n,)).fetchall()
            return [dict(r) for r in rows]
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return []


def stale_unverified(age_sec: int = 86400) -> list:
    """返回「unverified 且 last_seen 早于 age_sec」的检查项名（用于定向补跑闭环）。

    ★ 2026-11-23（实测闭环缺口：route_shadow 的高危 unverified 挂了 12 天）：
      full_scan / only_deep 检查在常规巡检里被跳过 ⇒ 它们的活跃问题每轮都被置成 unverified，
      没有到期补跑机制就永远等不到 resolved（面板一直显示"未处理/未验证"）。
      巡检每轮调用本函数拿名单，对超龄项做一次定向补跑即可自愈。
    """
    if not init():
        return []
    try:
        from datetime import timedelta
        cutoff = (datetime.now() - timedelta(seconds=int(age_sec))).strftime("%Y-%m-%d %H:%M:%S")
        c = _conn()
        try:
            rows = c.execute(
                "SELECT DISTINCT check_name FROM health_issue_states"
                " WHERE status='unverified' AND last_seen < ?", (cutoff,)
            ).fetchall()
        finally:
            c.close()
        return [r[0] for r in rows if r[0]]
    except Exception:
        return []


def counts() -> dict:
    """台账概览：new / ongoing / resolved 各多少。"""
    if not init():
        return {"new": 0, "ongoing": 0, "resolved": 0, "unverified": 0}
    try:
        c = _conn()
        try:
            out = {"new": 0, "ongoing": 0, "resolved": 0, "unverified": 0}
            for r in c.execute("SELECT status, COUNT(*) n FROM health_issue_states GROUP BY status"):
                if r["status"] in out:
                    out[r["status"]] = int(r["n"])
            return out
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return {"new": 0, "ongoing": 0, "resolved": 0}
