# -*- coding: utf-8 -*-
"""前端运行时异常采集（唯一真源 · 只读入库，绝不阻塞业务）

为什么需要：巡检是"周期体检"，抓不到**用户当场遇到的运行时异常**（白屏、组件炸了、
接口 500 未捕获）。原始诉求是"每个界面抛异常都要进总控台"，所以必须有这条通道。

设计要点（对齐 ADR-001/002，不上重件）：
  · **只存摘要**：message/stack 截断 + 脱敏（Key/token 一律 ***），不存整页快照、不存 DOM；
  · **指纹归并**：同 kind+message+路由+栈首帧 → 同一个 fingerprint，只累加计数，
    防止一个循环错误把表撑爆（这是"聚合"，不是"每条都存"）；
  · **限流**：单次上报 ≤20 条；同一指纹 10s 内只累加一次计数（last_bump 节流），last_seen 照常更新；
  · **绝不阻塞**：写失败只记日志；前端调用失败也不允许影响页面。
"""
import hashlib
import json
import logging
import re
import sqlite3
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

DB = Path(__file__).resolve().parents[3] / "backend" / "web3d.db"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS frontend_errors (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  fingerprint TEXT NOT NULL UNIQUE,   -- 归并键：kind|message|route|stack首帧
  kind        TEXT NOT NULL,          -- error | unhandledrejection | resource | api | backend | task
  source      TEXT DEFAULT 'frontend', -- frontend | backend（同一张表统一归并"运行时异常"）
  message     TEXT,
  stack_top   TEXT,                   -- 栈首帧（截断）
  route       TEXT,                   -- 出问题的页面路由
  component   TEXT,                   -- 可选：ErrorBoundary/组件名
  user_id     TEXT,
  ua          TEXT,
  count       INTEGER DEFAULT 1,
  status      TEXT DEFAULT 'open',    -- open | resolved | silenced
  first_seen  TEXT NOT NULL,
  last_seen   TEXT NOT NULL,
  last_bump   REAL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_fe_last ON frontend_errors(last_seen);
CREATE INDEX IF NOT EXISTS ix_fe_status ON frontend_errors(status);
"""

_SECRET = re.compile(r"(api[_-]?key|token|secret|password|authorization|cookie)", re.I)

# 可接受的上报类型（白名单：防任意脏数据入库）
KINDS = {"error", "unhandledrejection", "resource", "api", "backend", "task", "perf"}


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
            # 旧库补列（幂等）：source 用于区分前端上报 / 后端兜底采集
            cols = {r[1] for r in c.execute("PRAGMA table_info(frontend_errors)")}
            if "source" not in cols:
                c.execute("ALTER TABLE frontend_errors ADD COLUMN source TEXT DEFAULT 'frontend'")
            c.commit()
        finally:
            c.close()
        return True
    except Exception as e:  # noqa: BLE001
        logger.warning("[frontend_errors] init 失败：%s", e)
        return False


def _mask(s: str, limit: int) -> str:
    """脱敏 + 截断：前端报错里经常夹着带 token 的 URL / 请求体。"""
    if not s:
        return ""
    s = str(s)[:limit]
    # 顺序很重要：先抹 Bearer 令牌，再抹 key=value。否则 key 规则会先吃掉 "Bearer" 这个词，
    # 留下后面的令牌本体（实测漏网）。
    s = re.sub(r"(Bearer\s+)[A-Za-z0-9._\-]+", r"\1***", s)
    s = re.sub(r'("?(?:%s)"?\s*[:=]\s*)("[^"]*"|[^\s,}&]+)' % _SECRET.pattern, r"\1***", s, flags=re.I)
    s = re.sub(r"(sk-[A-Za-z0-9._\-]{6})[A-Za-z0-9._\-]+", r"\1***", s)
    return s


def _route_key(url: str) -> str:
    """把 https://host/admin/x?y=1 → /admin/x（同页不同参数归并为一条）。"""
    try:
        u = str(url or "")
        u = re.sub(r"^[a-zA-Z]+://[^/]+", "", u)
        return (u.split("?")[0].split("#")[0] or "/")[:200]
    except Exception:  # noqa: BLE001
        return "/"


def _first_frame(stack: str) -> str:
    for ln in str(stack or "").splitlines():
        ln = ln.strip()
        if ln and not ln.lower().startswith("error"):
            return ln[:200]
    return ""


def fingerprint(kind: str, message: str, route: str, stack: str) -> str:
    raw = "|".join([kind, _mask(message, 180), route, _first_frame(stack)])
    return hashlib.sha1(raw.encode("utf-8", "ignore")).hexdigest()[:32]


def report(items: list, *, user_id: Optional[str] = None, ua: Optional[str] = None) -> dict:
    """批量上报（≤20 条）。返回 {accepted, merged, rejected}。任何异常都不抛出。"""
    out = {"accepted": 0, "merged": 0, "rejected": 0}
    if not items or not init():
        return out
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    now_ts = time.time()
    rows, rejected = [], 0
    for it in items[:20]:
        if not isinstance(it, dict):
            rejected += 1
            continue
        kind = str(it.get("kind") or "error").strip().lower()
        if kind not in KINDS:
            rejected += 1
            continue
        msg = _mask(it.get("message") or "", 500)
        if not msg:
            rejected += 1
            continue
        route = _route_key(it.get("route") or it.get("url") or "")
        stack = _mask(it.get("stack") or "", 1200)
        src = "backend" if str(it.get("source") or "").lower() == "backend" else "frontend"
        rows.append((
            fingerprint(kind, msg, route, stack), kind, src, msg, _first_frame(stack),
            route, _mask(it.get("component") or "", 120),
            (str(user_id)[:64] if user_id else None), _mask(ua or "", 200),
            now, now, now_ts,
        ))
    if not rows:
        out["rejected"] = rejected
        return out
    try:
        c = _conn()
        try:
            for r in rows:
                cur = c.execute(
                    "INSERT OR IGNORE INTO frontend_errors"
                    "(fingerprint, kind, source, message, stack_top, route, component, user_id, ua,"
                    " first_seen, last_seen, last_bump) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", r)
                if cur.rowcount:  # 新指纹
                    out["accepted"] += 1
                    continue
                # 已存在：累加计数（10s 节流），last_seen 始终推进
                fp = r[0]
                row = c.execute("SELECT last_bump FROM frontend_errors WHERE fingerprint=?", (fp,)).fetchone()
                bump = now_ts - float(row["last_bump"] or 0) >= 10
                if bump:
                    # 复发即重开：已 resolved 的指纹再次出现 → 回到 open（Sentry 同语义）；
                    # 手动"静默"（silenced）保持不动，静默是人的决定，不能被自动覆盖。
                    c.execute("UPDATE frontend_errors SET count=count+1, last_seen=?, last_bump=?,"
                              " status=CASE WHEN status='resolved' THEN 'open' ELSE status END"
                              " WHERE fingerprint=?", (now, now_ts, fp))
                else:
                    c.execute("UPDATE frontend_errors SET last_seen=? WHERE fingerprint=?", (now, fp))
                out["merged"] += 1
            c.commit()
            # 防无限增长：只留最近 5000 条
            c.execute("DELETE FROM frontend_errors WHERE id NOT IN "
                      "(SELECT id FROM frontend_errors ORDER BY last_seen DESC LIMIT 5000)")
            c.commit()
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001 —— 采集失败绝不影响业务
        logger.warning("[frontend_errors] 写入失败：%s", e)
        return {"accepted": 0, "merged": 0, "rejected": len(items)}
    out["rejected"] = rejected
    return out


def list_errors(hours: int = 72, kind: Optional[str] = None,
                status: Optional[str] = None, limit: int = 100) -> list:
    if not init():
        return []
    n = max(1, min(int(limit or 100), 500))
    since = datetime.fromtimestamp(time.time() - max(1, hours) * 3600).strftime("%Y-%m-%d %H:%M:%S")
    where, args = ["last_seen>=?"], [since]
    if kind:
        where.append("kind=?"); args.append(kind)
    if status:
        where.append("status=?"); args.append(status)
    sql = "SELECT * FROM frontend_errors WHERE " + " AND ".join(where) + " ORDER BY last_seen DESC LIMIT ?"
    args.append(n)
    try:
        c = _conn(ro=True)
        try:
            out = []
            for r in c.execute(sql, tuple(args)):
                d = dict(r)
                d["severity"] = severity_of(d.get("kind"), d.get("source") or "frontend")
                out.append(d)
            return out
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return []


def stats(hours: int = 24) -> dict:
    if not init():
        return {"total": 0, "open": 0, "open_errors": 0, "open_perf": 0, "events": 0, "kinds": {}, "sources": {}, "top": []}
    since = datetime.fromtimestamp(time.time() - max(1, hours) * 3600).strftime("%Y-%m-%d %H:%M:%S")
    try:
        c = _conn(ro=True)
        try:
            row = c.execute(
                "SELECT COUNT(*) total,"
                " SUM(CASE WHEN status='open' AND kind!='perf' THEN 1 ELSE 0 END) open_,"
                " SUM(CASE WHEN status='open' AND kind='perf' THEN 1 ELSE 0 END) open_perf,"
                " SUM(CASE WHEN status='open' AND kind!='perf' THEN count ELSE 0 END) events,"
                " SUM(CASE WHEN status='open' AND kind='perf' THEN count ELSE 0 END) perf_events"
                " FROM frontend_errors WHERE last_seen>=?", (since,)).fetchone()
            # kinds / sources 只统计"未处理"的：已解决/已静默不代表当前仍在发生
            kinds = {r["kind"]: r["n"] for r in c.execute(
                "SELECT kind, COUNT(*) n FROM frontend_errors WHERE last_seen>=? AND status='open'"
                " AND kind!='perf' GROUP BY kind", (since,))}
            sources = {r["source"]: r["n"] for r in c.execute(
                "SELECT COALESCE(source,'frontend') source, COUNT(*) n FROM frontend_errors"
                " WHERE last_seen>=? AND status='open' AND kind!='perf'"
                " GROUP BY COALESCE(source,'frontend')", (since,))}
            top = [dict(r) for r in c.execute(
                # top 只取"仍未处理"的：已解决/已静默的不应再影响严重度判断
                "SELECT fingerprint, kind, COALESCE(source,'frontend') source, message, route, count, last_seen"
                " FROM frontend_errors WHERE last_seen>=? AND status='open' AND kind!='perf'"
                " ORDER BY count DESC, last_seen DESC LIMIT 8", (since,))]
            sev_rank = {"high": 3, "medium": 2, "low": 1}
            max_sev = "low"
            for t in top:
                s2 = severity_of(t.get("kind"), t.get("source") or "frontend")
                if sev_rank.get(s2, 0) > sev_rank.get(max_sev, 0):
                    max_sev = s2
            return {"total": int(row["total"] or 0),
                    "open": int(row["open_"] or 0),                 # 异常类（不含 perf）
                    "open_errors": int(row["open_"] or 0),
                    "open_perf": int(row["open_perf"] or 0),        # 性能事件单列，别混进异常数
                    "events": int(row["events"] or 0),
                    "perf_events": int(row["perf_events"] or 0),
                    "kinds": kinds, "sources": sources,
                    "max_severity": max_sev, "top": top}
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return {"total": 0, "open": 0, "open_errors": 0, "open_perf": 0, "events": 0, "perf_events": 0, "kinds": {}, "sources": {}, "top": []}


def set_status(fp: str, status: str) -> bool:
    """标记已解决/静默（按指纹）。只允许 open/resolved/silenced。"""
    if status not in ("open", "resolved", "silenced") or not init():
        return False
    try:
        c = _conn()
        try:
            cur = c.execute("UPDATE frontend_errors SET status=? WHERE fingerprint=?", (status, fp))
            c.commit()
            return bool(cur.rowcount)
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001
        logger.warning("[frontend_errors] set_status 失败：%s", e)
        return False




# 客户端断开 ≠ 服务端故障：这类"异常"不该进异常表（否则用户关页面就能把巡检刷黄）
_NOISE_PATTERNS = (
    "No response returned",          # Starlette：请求处理完但响应未发出（客户端已断开）
    "ClientDisconnected",
    "ConnectionResetError",
    "BrokenPipeError",
    "CancelledError",
)


def is_noise_exception(exc: BaseException) -> bool:
    try:
        name = type(exc).__name__
        if name in ("ClientDisconnected", "ConnectionResetError", "BrokenPipeError", "CancelledError"):
            return True
        msg = str(exc)
        return any(p in msg for p in _NOISE_PATTERNS)
    except Exception:  # noqa: BLE001
        return False




# 严重度口径（一套规则，前后端/通知中心共用同一判定）
_SEVERITY = {
    "backend": "high",        # 后端未捕获异常 / 5xx：服务端故障
    "task": "medium",         # 无人 await 的任务异常：多为后台作业/回调
    "api": "high",            # 前端看到的接口 5xx / 断网
    "error": "medium",        # 前端未捕获异常（白屏/组件炸）
    "unhandledrejection": "low",
    "resource": "low",
    "perf": "low",            # 性能事件：先记录，不喧宾夺主
}


def severity_of(kind: str, source: str = "frontend") -> str:
    return _SEVERITY.get(str(kind or ""), "medium")




# ---------------------------------------------------------------- 上报限流（匿名通道防刷）
# 背景：/system/errors/report 允许匿名（登录页也可能白屏），若无配额，攻击者/坏客户端
# 可用"每条消息都不重样"的方式把表塞满（表只保留最近 5000 条 ⇒ **真实事件会被挤掉**）。
# 项目已有全局 RateLimitMiddleware（slowapi，按角色+IP 每小时，见 app/core/rate_limiter.py）；
# 本层**只补它表达不了的"新增指纹配额"**（防用不重样 message 撑爆 5000 条上限），
# 请求节奏仅做很宽松的兜底（600/min）。多实例部署时应换成 Redis 计数。
_RATE_WINDOW = 60.0
_RATE_MAX_REQ = 600         # 请求节奏主要交给全局 RateLimitMiddleware；这里只做兜底
_RATE_MAX_NEW = 40          # 每窗口最多新增指纹数（防止用不同 message 刷爆表）
_RATE_STATE: dict = {}
_RATE_LOCK = threading.Lock()


def rate_allow(key: str, new_count: int = 0, *, trusted: bool = False,
               now: float | None = None) -> bool:
    """是否允许本次上报（请求级）。new_count 用于累加"新增指纹"配额。

    trusted=True（已登录用户）：配额放宽——登录态可追责，且后台单个页面确实可能一次爆多条；
    匿名（登录页/未登录）：严控，防止被当成公开写入接口刷库。
    """
    k = (key or "-")[:64]
    t = time.time() if now is None else now
    with _RATE_LOCK:
        st = _RATE_STATE.setdefault(k, {"req": [], "new": []})
        st["req"] = [x for x in st["req"] if t - x < _RATE_WINDOW]
        st["new"] = [x for x in st["new"] if t - x < _RATE_WINDOW]
        max_req = 1200 if trusted else _RATE_MAX_REQ
        max_new = 300 if trusted else _RATE_MAX_NEW
        if len(st["req"]) >= max_req:
            return False
        if new_count > 0 and len(st["new"]) + new_count > max_new:
            return False
        st["req"].append(t)
        st["new"].extend([t] * max(0, int(new_count)))
        # 防内存膨胀：状态表过大时清空（限流精度可短暂下降，但绝不 OOM）
        if len(_RATE_STATE) > 5000:
            _RATE_STATE.clear()
        return True


def capture_perf(method: str, path: str, duration_ms: int, *, source: str = "backend") -> None:
    """性能事件（非异常）：慢请求/慢接口。同样进指纹归并，作为"性能问题也能被监测"的入口。"""
    try:
        report([{
            "kind": "perf",
            "message": f"SLOW {method.upper()} {path} {int(duration_ms)}ms",
            "route": path,
            "source": "backend" if source == "backend" else "frontend",
        }])
    except Exception as e:  # noqa: BLE001
        logger.warning("[frontend_errors] 性能事件采集失败：%s", e)


def capture_backend(kind: str, message: str, *, stack: str = "", route: str = "",
                    component: str = "") -> None:
    """后端兜底采集（异常处理器 / 协程异常钩子直接调用，不经 HTTP 上报）。

    kind: backend（请求处理中的未捕获异常/5xx）| task（asyncio 任务异常）
    纪律同前端：失败只记日志，绝不影响响应。
    """
    try:
        report([{"kind": kind, "message": message, "stack": stack, "route": route,
                 "component": component, "source": "backend"}])
    except Exception as e:  # noqa: BLE001
        logger.warning("[frontend_errors] 后端异常采集失败：%s", e)
