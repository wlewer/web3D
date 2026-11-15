# -*- coding: utf-8 -*-
"""AI 会话记忆（会话 + 消息落库，供后台「AI管理 → 会话记忆」查看）

为什么需要：AI 助手的对话原本只存在浏览器 localStorage，换设备/清缓存就没了，
后台也无法审计"谁问过什么、助手答了什么"。这里把会话与消息落到服务端：

  · 会话：id（沿用前端会话 id，便于对账）/ 标题 / 用户 / 团队 / 部门 / Agent / 摘要 / 元数据；
  · 消息：按 seq 排序（用户/助手/工具），保留工具名与来源（model/kb/cache）；
  · 写入幂等：同一 message id 重复同步只算一次；同步失败不影响对话本身；
  · 删除：单删/批删；本地旧会话可一键导入（同样幂等）。
"""
import json
import logging
import sqlite3
import uuid
from datetime import datetime
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

DB = Path(__file__).resolve().parents[3] / "backend" / "web3d.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS ai_conversations (
  id            TEXT PRIMARY KEY,     -- 会话ID（前端 chat id）
  title         TEXT NOT NULL,
  user_id       TEXT,
  team_id       TEXT DEFAULT 'default',
  dept          TEXT,
  agent_id      TEXT,                 -- 模型/智能体标识
  summary       TEXT,
  meta          TEXT,                 -- JSON（来源、上下文等）
  message_count INTEGER DEFAULT 0,
  created_at    TEXT NOT NULL,
  updated_at    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_conv_updated ON ai_conversations(updated_at DESC);
CREATE TABLE IF NOT EXISTS ai_messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL,
  seq             INTEGER NOT NULL,
  role            TEXT NOT NULL,      -- user | assistant | tool
  content         TEXT,
  tools           TEXT,               -- JSON 数组（本轮工具名）
  source          TEXT,               -- model | kb | cache | error
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_msg_conv ON ai_messages(conversation_id, seq);
"""

MAX_CONTENT = 20000
MAX_TITLE = 200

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
            c.commit()
        finally:
            c.close()
        _inited = True
        return True
    except Exception as e:  # noqa: BLE001
        logger.warning("[agent_memory] init 失败：%s", e)
        return False


def _row_conv(r: sqlite3.Row) -> dict:
    d = dict(r)
    try:
        d["meta"] = json.loads(d.get("meta") or "{}")
    except Exception:  # noqa: BLE001
        d["meta"] = {}
    return d


def _row_msg(r: sqlite3.Row) -> dict:
    d = dict(r)
    try:
        d["tools"] = json.loads(d.get("tools") or "[]")
    except Exception:  # noqa: BLE001
        d["tools"] = []
    return d


def upsert_conversation(cid: str, *, title: str = "", user_id: str = "", agent_id: str = "",
                        dept: str = "", team_id: str = "default",
                        summary: str = "", meta: Optional[dict] = None,
                        created_at: str = "") -> None:
    """创建/更新会话壳（幂等）。title 为空时保留原值。"""
    cid = (cid or "").strip()
    if not cid:
        raise ValueError("conversation id 不能为空")
    if not init():
        raise RuntimeError("会话记忆库不可用")
    now = _now()
    created = (created_at or now)[:19]
    meta_json = json.dumps(meta or {}, ensure_ascii=False)[:4000]
    c = _conn()
    try:
        c.execute(
            "INSERT INTO ai_conversations(id,title,user_id,team_id,dept,agent_id,summary,meta,"
            "message_count,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,0,?,?)"
            " ON CONFLICT(id) DO UPDATE SET"
            " title=CASE WHEN excluded.title<>'' THEN excluded.title ELSE ai_conversations.title END,"
            " user_id=CASE WHEN excluded.user_id<>'' THEN excluded.user_id ELSE ai_conversations.user_id END,"
            " team_id=CASE WHEN excluded.team_id<>'' THEN excluded.team_id ELSE ai_conversations.team_id END,"
            " dept=CASE WHEN excluded.dept<>'' THEN excluded.dept ELSE ai_conversations.dept END,"
            " agent_id=CASE WHEN excluded.agent_id<>'' THEN excluded.agent_id ELSE ai_conversations.agent_id END,"
            " summary=CASE WHEN excluded.summary<>'' THEN excluded.summary ELSE ai_conversations.summary END,"
            " meta=CASE WHEN excluded.meta<>'{}' THEN excluded.meta ELSE ai_conversations.meta END,"
            " updated_at=excluded.updated_at",
            (cid, (title or "")[:MAX_TITLE], (user_id or "")[:64], (team_id or "default")[:64],
             (dept or "")[:128], (agent_id or "")[:128], (summary or "")[:1000], meta_json, created, now),
        )
        c.commit()
    finally:
        c.close()


def append_message(cid: str, *, mid: str, role: str, content: str, tools: Optional[list] = None,
                   source: str = "", created_at: str = "") -> bool:
    """追加消息（按 message id 幂等）。返回 True=新增，False=已存在/失败。"""
    cid = (cid or "").strip()
    mid = (mid or "").strip()
    if not cid or not mid or role not in ("user", "assistant", "tool"):
        return False
    if not init():
        return False
    ts = created_at or _now()
    c = _conn()
    try:
        row = c.execute("SELECT 1 FROM ai_conversations WHERE id=?", (cid,)).fetchone()
        if not row:
            # 会话壳不存在时自动补建（同步请求先到 message 的兜底）
            title = (content or "")[:18] or "新对话"
            c.execute(
                "INSERT INTO ai_conversations(id,title,user_id,team_id,dept,agent_id,summary,meta,"
                "message_count,created_at,updated_at) VALUES(?,?,'','default','','','','{}',0,?,?)",
                (cid, title, ts, ts),
            )
        # ★ 原子取号：把 MAX(seq)+1 放进同一条 INSERT..SELECT，避免两条并发同步拿到同一个 seq
        cur = c.execute(
            "INSERT OR IGNORE INTO ai_messages(id,conversation_id,seq,role,content,tools,source,created_at)"
            " SELECT ?,?,COALESCE(MAX(seq),0)+1,?,?,?,?,? FROM ai_messages WHERE conversation_id=?",
            (mid, cid, role, (content or "")[:MAX_CONTENT],
             json.dumps(tools or [], ensure_ascii=False)[:2000], (source or "")[:16], ts, cid),
        )
        inserted = cur.rowcount > 0
        count = c.execute("SELECT COUNT(*) FROM ai_messages WHERE conversation_id=?", (cid,)).fetchone()[0]
        c.execute(
            "UPDATE ai_conversations SET message_count=?, updated_at=CASE WHEN updated_at< ? THEN ? ELSE updated_at END"
            " WHERE id=?", (count, ts, ts, cid),
        )
        c.commit()
        return inserted
    finally:
        c.close()


def list_conversations(title: str = "", page: int = 1, page_size: int = 10,
                       user_id: str = "") -> dict:
    if not init():
        return {"items": [], "total": 0, "page": page, "page_size": page_size}
    page = max(1, int(page or 1))
    page_size = max(1, min(int(page_size or 10), 100))
    where = "WHERE 1=1"
    args: list = []
    if title:
        where += " AND title LIKE ?"
        args.append(f"%{title}%")
    if user_id:
        where += " AND user_id=?"
        args.append(user_id)
    try:
        c = _conn(ro=True)
        try:
            total = c.execute(f"SELECT COUNT(*) FROM ai_conversations {where}", args).fetchone()[0]
            rows = c.execute(
                f"SELECT * FROM ai_conversations {where} ORDER BY updated_at DESC, id DESC LIMIT ? OFFSET ?",
                args + [page_size, (page - 1) * page_size],
            ).fetchall()
            return {"items": [_row_conv(r) for r in rows], "total": total,
                    "page": page, "page_size": page_size}
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001
        logger.warning("[agent_memory] 列表失败：%s", e)
        return {"items": [], "total": 0, "page": page, "page_size": page_size}


MAX_DETAIL_MESSAGES = 2000


def get_conversation(cid: str, limit: int = MAX_DETAIL_MESSAGES) -> Optional[dict]:
    if not init():
        return None
    limit = max(1, min(int(limit or MAX_DETAIL_MESSAGES), MAX_DETAIL_MESSAGES))
    try:
        c = _conn(ro=True)
        try:
            row = c.execute("SELECT * FROM ai_conversations WHERE id=?", (cid,)).fetchone()
            if not row:
                return None
            total = c.execute("SELECT COUNT(*) FROM ai_messages WHERE conversation_id=?", (cid,)).fetchone()[0]
            # ★ 超长会话取"最近 N 条"再按时间正序展示；created_at 优先（导入消息可能早于 live），seq 兜底
            msgs = c.execute(
                "SELECT * FROM (SELECT * FROM ai_messages WHERE conversation_id=? "
                "ORDER BY created_at DESC, seq DESC, id DESC LIMIT ?) "
                "ORDER BY created_at ASC, seq ASC, id ASC", (cid, limit)
            ).fetchall()
            return {"conversation": _row_conv(row), "messages": [_row_msg(m) for m in msgs],
                    "total_messages": total, "truncated": total > limit}
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return None


def get_owner(cid: str) -> Optional[str]:
    """轻量查会话归属（同步前的越权校验用，不加载消息）。"""
    if not init():
        return None
    try:
        c = _conn(ro=True)
        try:
            row = c.execute("SELECT user_id FROM ai_conversations WHERE id=?", (cid,)).fetchone()
            return (row["user_id"] or "") if row else None
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return None


def delete_conversation(cid: str) -> bool:
    if not init():
        return False
    c = _conn()
    try:
        c.execute("DELETE FROM ai_messages WHERE conversation_id=?", (cid,))
        cur = c.execute("DELETE FROM ai_conversations WHERE id=?", (cid,))
        c.commit()
        return cur.rowcount > 0
    finally:
        c.close()


def delete_many(ids: list) -> int:
    if not init() or not ids:
        return 0
    ids = [str(x)[:64] for x in ids][:500]
    marks = ",".join("?" * len(ids))
    c = _conn()
    try:
        c.execute(f"DELETE FROM ai_messages WHERE conversation_id IN ({marks})", ids)
        cur = c.execute(f"DELETE FROM ai_conversations WHERE id IN ({marks})", ids)
        c.commit()
        return cur.rowcount
    finally:
        c.close()


def import_conversations(items: list, user_id: str = "") -> dict:
    """把前端 localStorage 的历史会话一次性导入（幂等：同 id/消息 id 不重复）。"""
    created = messages = 0
    for it in items or []:
        cid = str(it.get("id") or "").strip() or f"import-{uuid.uuid4().hex[:12]}"
        turns = it.get("turns") or []
        created_at = _ts(it.get("createdAt")) or _now()
        try:
            upsert_conversation(
                cid, title=str(it.get("title") or "新对话")[:MAX_TITLE], user_id=user_id,
                agent_id=str((it.get("agentId") or ""))[:128], meta={"origin": "import"},
                created_at=created_at,
            )
            for idx, t in enumerate(turns):
                role = t.get("role") if t.get("role") in ("user", "assistant", "tool") else "user"
                mid = str(t.get("id") or f"{cid}-{idx}")
                if append_message(cid, mid=mid, role=role, content=str(t.get("text") or ""),
                                  tools=t.get("tools") or [], source=t.get("source") or "",
                                  created_at=_ts(t.get("createdAt")) or created_at):
                    messages += 1
            created += 1
        except Exception as e:  # noqa: BLE001
            logger.warning("[agent_memory] 导入会话 %s 失败：%s", cid, e)
    return {"conversations": created, "messages": messages}


def _ts(v) -> str:
    """前端毫秒时间戳 → 'YYYY-MM-DD HH:MM:SS'；已是字符串则原样截断。"""
    if not v:
        return ""
    try:
        if isinstance(v, (int, float)):
            return datetime.fromtimestamp(v / 1000.0).strftime("%Y-%m-%d %H:%M:%S")
        return str(v)[:19]
    except Exception:  # noqa: BLE001
        return ""


def stats() -> dict:
    if not init():
        return {"conversations": 0, "messages": 0}
    try:
        c = _conn(ro=True)
        try:
            return {
                "conversations": c.execute("SELECT COUNT(*) FROM ai_conversations").fetchone()[0],
                "messages": c.execute("SELECT COUNT(*) FROM ai_messages").fetchone()[0],
            }
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return {"conversations": 0, "messages": 0}
