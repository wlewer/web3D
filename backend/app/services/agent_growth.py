# -*- coding: utf-8 -*-
"""智能体自我成长（经验库 + 改进提案 + 知识缺口）

"自我成长"在这里是可验证的三件事，不是玄学：
  1. **经验库**：把"诊断结论 + 处置步骤 + 证据"沉淀成结构化经验，经验验证通过后进入检索库，
     下次同类问题**直接可用**（kb.search 会一起检索），这就是"越用越懂这套系统"。
  2. **改进提案**：用真实数据（重复异常、持续巡检问题、诊断未沉淀、经验未验证、检索缺口）
     生成带证据与验证方法的提案；**必须人工采纳**，不自动改代码、不自动上线。
  3. **研究想法**：人（或 AI 起草）提交的新功能/技术/开源方案想法，同样走提案状态机。

硬边界（安全）：
  · 未验证（verified=0）的经验**永远不作为事实**参与回答；
  · 不自动修改代码/配置、不自动执行修复、不自我采纳提案；
  · 每个提案都必须有 evidence（数据依据）+ verify_plan（怎么证明有效）；
  · 写失败只记日志，不阻塞调用方。
"""
import json
import logging
import re
import sqlite3
from datetime import datetime, timedelta
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

DB = Path(__file__).resolve().parents[3] / "backend" / "web3d.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS agent_lessons (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT DEFAULT '',         -- 关联问题指纹（check|kind|subject），可空
  title       TEXT NOT NULL,
  problem     TEXT,                    -- 现象
  root_cause  TEXT NOT NULL,           -- 根因
  steps       TEXT,                    -- JSON 数组：处置步骤
  evidence    TEXT,                    -- JSON：工具/接口/日志/截图摘要
  verified    INTEGER DEFAULT 0,       -- 0 待验证 / 1 已验证（只有 1 才参与回答）
  verify_note TEXT,
  source      TEXT DEFAULT 'ai',       -- ai | manual
  created_by  TEXT,
  created_at  TEXT NOT NULL,
  updated_at  TEXT NOT NULL,
  hits        INTEGER DEFAULT 0,
  last_used_at TEXT
);
CREATE INDEX IF NOT EXISTS ix_al_fp ON agent_lessons(fingerprint);
CREATE INDEX IF NOT EXISTS ix_al_ts ON agent_lessons(created_at);

CREATE TABLE IF NOT EXISTS agent_proposals (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  kind         TEXT NOT NULL,         -- repeat_error|persistent_issue|diagnosis_unsaved|lesson_unverified|knowledge_gap|idea
  dedupe_key   TEXT NOT NULL UNIQUE,  -- kind|target（重复分析不重复建）
  title        TEXT NOT NULL,
  summary      TEXT,
  evidence     TEXT,                  -- JSON
  suggestion   TEXT,                  -- 建议动作
  verify_plan  TEXT,                  -- 怎么证明有效
  status       TEXT DEFAULT 'draft',  -- draft|accepted|rejected|done
  note         TEXT,
  created_by   TEXT,
  updated_by   TEXT,
  created_at   TEXT NOT NULL,
  updated_at   TEXT NOT NULL,
  last_seen    TEXT NOT NULL,
  occurrences  INTEGER DEFAULT 1
);
CREATE INDEX IF NOT EXISTS ix_ap_status ON agent_proposals(status);

CREATE TABLE IF NOT EXISTS kb_misses (
  q_norm     TEXT PRIMARY KEY,
  q          TEXT NOT NULL,
  count      INTEGER DEFAULT 1,
  first_seen TEXT NOT NULL,
  last_seen  TEXT NOT NULL
);
"""

MAX_STEPS = 12
MAX_TEXT = 4000
MAX_EVIDENCE = 4000


def _now() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def _conn(ro: bool = False) -> sqlite3.Connection:
    if ro and DB.is_file():
        c = sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=8)
    else:
        c = sqlite3.connect(str(DB), timeout=10)
    c.row_factory = sqlite3.Row
    return c


_inited = False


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
            c.commit()
        finally:
            c.close()
        _inited = True
        return True
    except Exception as e:  # noqa: BLE001
        logger.warning("[agent_growth] init 失败：%s", e)
        return False


# ───────────────────────────── 经验库 ─────────────────────────────
def add_lesson(*, title: str, root_cause: str, problem: str = "", steps: Optional[list] = None,
               evidence: dict | None = None, fingerprint: str = "", source: str = "ai",
               created_by: str = "", verified: bool = False, verify_note: str = "") -> dict:
    t = (title or "").strip()
    rc = (root_cause or "").strip()
    if not t:
        raise ValueError("title 不能为空")
    if not rc:
        raise ValueError("root_cause 不能为空（经验必须写清根因，否则等于没沉淀）")
    if not init():
        raise RuntimeError("经验库不可用")
    acts = [str(s)[:300] for s in (steps or [])][:MAX_STEPS]
    ev = evidence if isinstance(evidence, dict) else {}
    now = _now()
    fp = (fingerprint or "")[:300]
    c = _conn()
    try:
        # ★ 同一指纹的**未验证**经验只保留最新一条（重复诊断不灌噪声）；
        #   已验证经验不改写（历史与验证结论必须留痕）
        if fp and not verified:
            dup = c.execute(
                "SELECT id FROM agent_lessons WHERE fingerprint=? AND verified=0 ORDER BY id DESC LIMIT 1", (fp,)
            ).fetchone()
            if dup:
                c.execute(
                    "UPDATE agent_lessons SET title=?, problem=?, root_cause=?, steps=?, evidence=?, updated_at=?"
                    " WHERE id=?",
                    (t[:200], (problem or "")[:MAX_TEXT], rc[:2000], json.dumps(acts, ensure_ascii=False),
                     json.dumps(ev, ensure_ascii=False)[:MAX_EVIDENCE], now, dup["id"]),
                )
                c.commit()
                logger.info("[agent_growth] 更新未验证经验 #%s（同指纹去重）", dup["id"])
                return {"id": dup["id"], "title": t, "verified": False, "created_at": now, "updated": True}
        cur = c.execute(
            "INSERT INTO agent_lessons(fingerprint,title,problem,root_cause,steps,evidence,verified,"
            "verify_note,source,created_by,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)",
            (fp, t[:200], (problem or "")[:MAX_TEXT], rc[:2000],
             json.dumps(acts, ensure_ascii=False), json.dumps(ev, ensure_ascii=False)[:MAX_EVIDENCE],
             1 if verified else 0, (verify_note or "")[:500], (source or "ai")[:16],
             (created_by or "")[:64], now, now),
        )
        c.commit()
        rid = cur.lastrowid
    finally:
        c.close()
    logger.info("[agent_growth] 新增经验 #%s verified=%s", rid, verified)
    return {"id": rid, "title": t, "verified": bool(verified), "created_at": now}


def verify_lesson(lesson_id: int, note: str = "", by: str = "") -> bool:
    """人工/复测确认后把经验标为已验证（只有已验证的经验才会被当事实引用）"""
    if not init():
        return False
    c = _conn()
    try:
        c.execute("UPDATE agent_lessons SET verified=1, verify_note=?, updated_at=? WHERE id=?",
                  ((note or "")[:500], _now(), int(lesson_id)))
        c.commit()
        return c.total_changes > 0
    finally:
        c.close()


def _lesson_row(r: sqlite3.Row) -> dict:
    d = dict(r)
    for k in ("steps", "evidence"):
        try:
            d[k] = json.loads(d.get(k) or ("[]" if k == "steps" else "{}"))
        except Exception:  # noqa: BLE001
            d[k] = [] if k == "steps" else {}
    d["verified"] = bool(d.get("verified"))
    return d


def list_lessons(q: str = "", fingerprint: str = "", verified: Optional[bool] = None,
                 limit: int = 50) -> list:
    if not init():
        return []
    sql = "SELECT * FROM agent_lessons WHERE 1=1"
    args: list = []
    if fingerprint:
        sql += " AND fingerprint=?"
        args.append(fingerprint)
    if verified is not None:
        sql += " AND verified=?"
        args.append(1 if verified else 0)
    if q:
        sql += " AND (title LIKE ? OR problem LIKE ? OR root_cause LIKE ?)"
        like = f"%{q}%"
        args += [like, like, like]
    sql += " ORDER BY id DESC LIMIT ?"
    args.append(max(1, min(int(limit), 200)))
    try:
        c = _conn(ro=True)
        try:
            return [_lesson_row(r) for r in c.execute(sql, args)]
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return []


def _tokens(q: str) -> list:
    q = (q or "").strip().lower()
    if not q:
        return []
    terms = [t for t in re.split(r"[\s,，。;；/]+", q) if len(t) >= 2]
    for token in re.findall(r"[\u4e00-\u9fa5]{2,}", q):
        for i in range(len(token) - 1):
            terms.append(token[i:i + 2])
    return list(dict.fromkeys(terms))[:24]


def search_lessons(q: str, limit: int = 3) -> list:
    """只检索**已验证**经验（未验证的不许当事实用）。关键词打分，和知识卡同口径。"""
    terms = _tokens(q)
    if not terms:
        return []
    rows = list_lessons(verified=True, limit=200)
    scored = []
    for r in rows:
        hay_title = (r.get("title") or "").lower()
        hay_body = " ".join([
            (r.get("problem") or ""), (r.get("root_cause") or ""),
            " ".join(r.get("steps") or []),
        ]).lower()
        s = 0
        for t in terms:
            if t in hay_title:
                s += 5
            if t in hay_body:
                s += 2
        if s > 0:
            scored.append((s, r))
    scored.sort(key=lambda x: -x[0])
    out = []
    for s, r in scored[: max(1, min(int(limit or 3), 10))]:
        steps = r.get("steps") or []
        out.append({
            "id": f"lesson-{r['id']}",
            "type": "lesson",
            "title": r.get("title") or "经验",
            "tags": ["经验", "已验证"],
            "summary": r.get("root_cause") or "",
            "facts": [{"k": "根因", "v": r.get("root_cause") or ""}]
            + ([{"k": "处置", "v": " → ".join([str(x) for x in steps])}] if steps else []),
            "source": f"已验证经验 #{r['id']}（{r.get('verify_note') or '人工复测通过'}）",
            "score": s,
        })
    return out


# ───────────────────────────── 知识缺口 ─────────────────────────────
def record_kb_miss(q: str) -> None:
    """kb.search 未命中时记一笔（归一化去重累加），用于发现"库里没有的知识"。"""
    raw = (q or "").strip()
    if len(raw) < 2 or len(raw) > 120:
        return
    # 归一化与前端 answerCache 同口径：去空白 + 去标点，避免"同一句话换个标点"就分身
    norm = re.sub(r"[\s\u3000，。！？、；：,.!?;:\"'“”‘’（）()【】\[\]]+", "", raw.lower())
    if not init():
        return
    now = _now()
    try:
        c = _conn()
        try:
            c.execute(
                "INSERT INTO kb_misses(q_norm,q,count,first_seen,last_seen) VALUES(?,?,1,?,?) "
                "ON CONFLICT(q_norm) DO UPDATE SET count=count+1, last_seen=excluded.last_seen, q=excluded.q",
                (norm[:120], raw[:120], now, now),
            )
            c.commit()
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001
        logger.warning("[agent_growth] 记录知识缺口失败：%s", e)


# ───────────────────────────── 提案 ─────────────────────────────
VALID_STATUS = {"draft", "accepted", "rejected", "done"}


def upsert_proposal(*, kind: str, dedupe_key: str, title: str, summary: str = "",
                    evidence: dict | None = None, suggestion: str = "", verify_plan: str = "",
                    created_by: str = "system", occurrences: int = 1) -> None:
    """同 dedupe_key 已存在时只更新证据/时间/次数；**已驳回/已完成的不自动重开**（避免反复打扰）。"""
    now = _now()
    ev = json.dumps(evidence or {}, ensure_ascii=False)[:MAX_EVIDENCE]
    c = _conn()
    try:
        cur = c.execute("SELECT id,status,occurrences FROM agent_proposals WHERE dedupe_key=?", (dedupe_key,))
        row = cur.fetchone()
        if row:
            c.execute(
                "UPDATE agent_proposals SET title=?, summary=?, evidence=?, suggestion=?, verify_plan=?,"
                " updated_at=?, last_seen=?, occurrences=MAX(occurrences, ?) WHERE id=?",
                (title[:200], (summary or "")[:1000], ev, (suggestion or "")[:1000],
                 (verify_plan or "")[:1000], now, now, int(occurrences), row["id"]),
            )
        else:
            c.execute(
                "INSERT INTO agent_proposals(kind,dedupe_key,title,summary,evidence,suggestion,verify_plan,"
                "status,created_by,created_at,updated_at,last_seen,occurrences) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)",
                (kind[:32], dedupe_key[:300], title[:200], (summary or "")[:1000], ev,
                 (suggestion or "")[:1000], (verify_plan or "")[:1000], "draft",
                 (created_by or "system")[:64], now, now, now, int(occurrences)),
            )
        c.commit()
    finally:
        c.close()


def set_proposal_status(proposal_id: int, status: str, by: str = "", note: str = "") -> bool:
    if status not in VALID_STATUS:
        raise ValueError(f"非法状态：{status}")
    if not init():
        return False
    c = _conn()
    try:
        c.execute("UPDATE agent_proposals SET status=?, note=?, updated_by=?, updated_at=? WHERE id=?",
                  (status, (note or "")[:500], (by or "")[:64], _now(), int(proposal_id)))
        c.commit()
        return c.total_changes > 0
    finally:
        c.close()


def _proposal_row(r: sqlite3.Row) -> dict:
    d = dict(r)
    try:
        d["evidence"] = json.loads(d.get("evidence") or "{}")
    except Exception:  # noqa: BLE001
        d["evidence"] = {}
    return d


def list_proposals(status: str = "", limit: int = 100) -> list:
    if not init():
        return []
    sql = "SELECT * FROM agent_proposals"
    args: list = []
    if status:
        sql += " WHERE status=?"
        args.append(status)
    sql += " ORDER BY CASE status WHEN 'draft' THEN 0 WHEN 'accepted' THEN 1 ELSE 2 END, last_seen DESC LIMIT ?"
    args.append(max(1, min(int(limit), 300)))
    try:
        c = _conn(ro=True)
        try:
            return [_proposal_row(r) for r in c.execute(sql, args)]
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return []


def generate_proposals() -> dict:
    """按真实数据扫一遍，生成/更新提案。返回 {created, updated, total}。

    规则全部可解释、可复现：
      1. 重复运行时异常：open 且 7 天内累计 ≥5 次
      2. 持续巡检问题：open 且 occurrences ≥3
      3. 诊断已出但经验未沉淀：诊断卡超过 3 天，且没有任何已验证经验
      4. 经验待验证：未验证且超过 14 天
      5. 知识缺口：检索未命中累计 ≥3 次（30 天内）
    """
    if not init():
        return {"created": 0, "updated": 0, "total": 0}
    now = datetime.now()
    day7 = (now - timedelta(days=7)).strftime("%Y-%m-%d %H:%M:%S")
    day3 = (now - timedelta(days=3)).strftime("%Y-%m-%d %H:%M:%S")
    day14 = (now - timedelta(days=14)).strftime("%Y-%m-%d %H:%M:%S")
    day30 = (now - timedelta(days=30)).strftime("%Y-%m-%d %H:%M:%S")

    before = {r["dedupe_key"] for r in _safe_query("SELECT dedupe_key FROM agent_proposals")}

    c = _conn(ro=True)
    try:
        for r in _rows(
            c,
            "SELECT fingerprint,kind,source,message,route,count,first_seen,last_seen FROM frontend_errors "
            "WHERE status='open' AND count>=5 AND last_seen>=? ORDER BY count DESC LIMIT 30", (day7,)
        ):
            upsert_proposal(
                kind="repeat_error",
                dedupe_key=f"repeat_error|{r['fingerprint']}",
                title=f"重复运行时异常：{(r['message'] or r['fingerprint'])[:40]}",
                summary=f"{r['source'] or ''}/{r['kind'] or ''} 近 7 天累计 {r['count']} 次，最近 {r['last_seen']}",
                evidence={"fingerprint": r["fingerprint"], "count": r["count"], "route": r["route"],
                          "first_seen": r["first_seen"], "last_seen": r["last_seen"]},
                suggestion="先按指纹归因：确认为噪声→静默并写明理由；确有缺陷→修复后复测（不要只静默）",
                verify_plan=f"该指纹在 7 天内不再新增，或状态改为 resolved（可用 GET /system/errors 核对）",
                occurrences=r["count"],
            )

        for r in _rows(
            c,
            "SELECT fingerprint,check_name,kind,subject,severity,detail,first_seen,last_seen,occurrences "
            "FROM health_issue_states WHERE status='open' AND occurrences>=3 ORDER BY occurrences DESC LIMIT 30"
        ):
            upsert_proposal(
                kind="persistent_issue",
                dedupe_key=f"persistent_issue|{r['fingerprint']}",
                title=f"持续巡检问题：{r['check_name'] or ''} · {(r['subject'] or '')[:40]}",
                summary=f"连续 {r['occurrences']} 次出现（{r['severity']}），最近 {r['last_seen']}",
                evidence={"fingerprint": r["fingerprint"], "occurrences": r["occurrences"],
                          "severity": r["severity"], "detail": (r["detail"] or "")[:300],
                          "first_seen": r["first_seen"], "last_seen": r["last_seen"]},
                suggestion="对照诊断卡执行处置；处置完跑一次巡检确认恢复，并把有效步骤沉淀为经验卡",
                verify_plan="下一次巡检该指纹消失或降级（GET /system/health/checks 核对）",
                occurrences=r["occurrences"],
            )

        for r in _rows(
            c,
            "SELECT d.fingerprint, d.title, d.created_at FROM health_diagnoses d "
            "JOIN (SELECT fingerprint, MAX(id) AS mid FROM health_diagnoses GROUP BY fingerprint) t ON t.mid=d.id "
            "WHERE d.created_at<=? "
            "AND NOT EXISTS(SELECT 1 FROM agent_lessons l WHERE l.fingerprint=d.fingerprint AND l.verified=1) "
            "ORDER BY d.id DESC LIMIT 20", (day3,)
        ):
            upsert_proposal(
                kind="diagnosis_unsaved",
                dedupe_key=f"diagnosis_unsaved|{r['fingerprint']}",
                title=f"诊断已出但经验未沉淀：{(r['title'] or r['fingerprint'])[:40]}",
                summary=f"诊断卡创建于 {r['created_at']}，但尚无已验证经验",
                evidence={"fingerprint": r["fingerprint"], "diagnosis_at": r["created_at"]},
                suggestion="把诊断结论整理成经验卡（根因 + 步骤 + 证据），复测后标为已验证",
                verify_plan="经验卡 verified=1 且能通过 kb.search 命中",
            )

        for r in _rows(
            c,
            "SELECT id,title,created_at,fingerprint FROM agent_lessons WHERE verified=0 AND created_at<=? "
            "ORDER BY id DESC LIMIT 20", (day14,)
        ):
            upsert_proposal(
                kind="lesson_unverified",
                dedupe_key=f"lesson_unverified|{r['id']}",
                title=f"经验待验证：{(r['title'] or '')[:40]}",
                summary=f"经验 #{r['id']} 创建于 {r['created_at']}，超过 14 天仍未验证（未验证不会参与回答）",
                evidence={"lesson_id": r["id"], "fingerprint": r["fingerprint"], "created_at": r["created_at"]},
                suggestion="按经验里写的方法复测；通过后在成长面板点“验证”",
                verify_plan="经验标记 verified=1，并在同类提问的 kb.search 结果中出现",
            )

        for r in _rows(
            c,
            "SELECT q_norm,q,count,last_seen FROM kb_misses WHERE count>=3 AND last_seen>=? "
            "ORDER BY count DESC LIMIT 20", (day30,)
        ):
            upsert_proposal(
                kind="knowledge_gap",
                dedupe_key=f"knowledge_gap|{r['q_norm']}",
                title=f"知识缺口：{(r['q'] or '')[:40]}",
                summary=f"检索未命中累计 {r['count']} 次（最近 {r['last_seen']}）",
                evidence={"q": r["q"], "count": r["count"], "last_seen": r["last_seen"]},
                suggestion="补一张知识卡或经验卡（必须带 source），否则这类问题模型只能靠推断",
                verify_plan="补卡后同一问题 kb.search 能命中（分数 ≥ 12）",
                occurrences=r["count"],
            )
    finally:
        c.close()

    after = {r["dedupe_key"] for r in _safe_query("SELECT dedupe_key FROM agent_proposals")}
    return {"created": len(after - before), "updated": len(before & after), "total": len(after)}


def _rows(conn: sqlite3.Connection, sql: str, args: tuple = ()) -> list:
    """单条规则查询容错：某张表还没建/被锁，不应让整轮分析崩掉（其余规则照跑）。"""
    try:
        return conn.execute(sql, args).fetchall()
    except Exception as e:  # noqa: BLE001
        logger.warning("[agent_growth] 规则查询跳过：%s", e)
        return []


def _safe_query(sql: str, args: tuple = ()) -> list:
    try:
        c = _conn(ro=True)
        try:
            return c.execute(sql, args).fetchall()
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return []


def stats() -> dict:
    if not init():
        return {"lessons": 0, "verified": 0, "proposals_draft": 0, "misses": 0}
    try:
        c = _conn(ro=True)
        try:
            return {
                "lessons": c.execute("SELECT COUNT(*) FROM agent_lessons").fetchone()[0],
                "verified": c.execute("SELECT COUNT(*) FROM agent_lessons WHERE verified=1").fetchone()[0],
                "proposals_draft": c.execute("SELECT COUNT(*) FROM agent_proposals WHERE status='draft'").fetchone()[0],
                "misses": c.execute("SELECT COUNT(*) FROM kb_misses").fetchone()[0],
            }
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return {"lessons": 0, "verified": 0, "proposals_draft": 0, "misses": 0}
