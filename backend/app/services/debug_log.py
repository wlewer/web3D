"""全局 Debug 日志（按功能域分 scope，统一在 admin/ai/logs 的「Debug 日志」页签查询/开关）

设计目标（2026-10-30 用户要求 + 本轮优化）：
  1. **一处统一**：任何功能的调试输出都进这里，不在各界面各做局部日志面板；
  2. **按功能域 scope + 中文前缀**：scope='collision' → 每行前缀 `[碰撞调试]`，
     warn/error 分别用 `[碰撞调试!]` / `[碰撞调试×]`，页面按 scope/级别/关键字过滤；
  3. **默认关闭、可热开关**：全局总闸 + 每 scope 独立开关（持久化到 logs/debug/config.json）；
     关闭时 `dbg()` 立即返回（零写盘/零内存/零格式化）；
  4. **不污染业务目录**：`logs/debug/<scope>.log`，2MB 自动截断；启动时清理 7 天前的文件；
  5. **便于后续按界面接入**（本轮新增的三个甜点）：
       · `log_scope("collision", "重建碰撞体")`   —— 代码块进出+耗时+异常自动记录；
       · `push("collision", "点了重建按钮", model=…)` —— 前端动作也进同一条时间线；
       · `dbg(..., level="warn")` —— 告警/错误分级，页面可只看问题。

用法（业务侧一行）：
    from app.services.debug_log import dbg, log_scope, push
    dbg("collision", "尝试#1 不合格", level="warn", density=0.0003)
    with log_scope("collision", "重建碰撞体", model_id=mid):
        ...
"""
from __future__ import annotations

import json
import logging
import threading
import time
from collections import deque
from contextlib import contextmanager
from pathlib import Path
from typing import Optional

logger = logging.getLogger(__name__)

# 功能域注册表：scope → 展示名（页面下拉/前缀都用它；后续按界面加深时先在此登记）
SCOPES: dict[str, str] = {
    "collision": "碰撞调试",
    "lod": "LOD 调试",
    "convert": "转换调试",
    "walk": "行走调试",
    "showcase": "前台调试",
}

LEVELS = ("debug", "info", "warn", "error")
_LEVEL_MARK = {"debug": "", "info": "", "warn": "!", "error": "×"}
_LEVEL_RANK = {"debug": 10, "info": 20, "warn": 30, "error": 40}

_RING_MAX = 2000
_RINGS: dict[str, deque] = {}
_LOCK = threading.Lock()
_FILE_MAX_BYTES = 2 * 1024 * 1024
_MAX_MSG = 2000                       # 单条消息上限（防超大对象把日志刷爆）
_KEEP_DAYS = 7
# 对外打点（/debug/push，免登录）的限流闸门
_PUSH_WINDOW_SEC = 60.0
_PUSH_LIMIT = 900
_PUSH_STATE: dict = {"start": 0.0, "count": 0, "dropped": 0}
_FLAGS: dict = {"global": True, "scopes": {"collision": True}}
_FLAGS_LOADED = False
_PATH_CACHE: dict[str, Optional[Path]] = {}


# ---------------- 路径与开关 ----------------
def _debug_dir() -> Optional[Path]:
    if "_dir" in _PATH_CACHE:
        return _PATH_CACHE["_dir"]  # type: ignore[return-value]
    d: Optional[Path]
    try:
        from app.utils.model_path import get_project_root
        d = get_project_root() / "logs" / "debug"
        d.mkdir(parents=True, exist_ok=True)
    except Exception:  # noqa: BLE001
        d = None
    _PATH_CACHE["_dir"] = d
    return d


def _config_path() -> Optional[Path]:
    d = _debug_dir()
    return (d / "config.json") if d is not None else None


def _log_path(scope: str) -> Optional[Path]:
    key = f"log:{scope}"
    if key in _PATH_CACHE:
        return _PATH_CACHE[key]
    d = _debug_dir()
    p: Optional[Path] = None
    if d is not None:
        try:
            p = d / f"{scope}.log"
        except Exception:  # noqa: BLE001
            p = None
    elif scope:
        import tempfile
        p = Path(tempfile.gettempdir()) / f"debug_{scope}.log"
    _PATH_CACHE[key] = p
    return p


def _load_flags() -> None:
    global _FLAGS, _FLAGS_LOADED
    if _FLAGS_LOADED:
        return
    _FLAGS_LOADED = True
    p = _config_path()
    if p is None or not p.exists():
        return
    try:
        data = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            if isinstance(data.get("global"), bool):
                _FLAGS["global"] = data["global"]
            sc = data.get("scopes")
            if isinstance(sc, dict):
                _FLAGS["scopes"] = {str(k): bool(v) for k, v in sc.items()}
    except Exception:  # noqa: BLE001
        pass


def _save_flags() -> None:
    p = _config_path()
    if p is None:
        return
    try:
        p.write_text(json.dumps(_FLAGS, ensure_ascii=False, indent=2), encoding="utf-8")
    except Exception as e:  # noqa: BLE001
        logger.debug(f"[debug] 开关保存失败: {e}")


def is_enabled(scope: str) -> bool:
    _load_flags()
    if not _FLAGS.get("global", True):
        return False
    return bool((_FLAGS.get("scopes") or {}).get(scope, False))


def flags() -> dict:
    _load_flags()
    sc = _FLAGS.get("scopes") or {}
    return {
        "global": bool(_FLAGS.get("global", True)),
        "scopes": {k: {"name": SCOPES.get(k, k), "enabled": bool(sc.get(k, False))} for k in SCOPES},
        # 对外打点是免登录可达的，限流必须在页面上看得见 —— 否则"日志怎么变少了"永远只能猜。
        "pushRate": {"windowSec": _PUSH_WINDOW_SEC, "limit": _PUSH_LIMIT,
                     "inWindow": int(_PUSH_STATE.get("count", 0)),
                     "dropped": int(_PUSH_STATE.get("dropped", 0))},
    }


def set_flags(scope: str = "", enabled: bool = True) -> dict:
    """开关：scope 为空 = 总闸；否则只改该功能域。"""
    _load_flags()
    with _LOCK:
        if not scope:
            _FLAGS["global"] = bool(enabled)
        else:
            sc = dict(_FLAGS.get("scopes") or {})
            sc[scope] = bool(enabled)
            _FLAGS["scopes"] = sc
        _save_flags()
    logger.info(f"[debug] 开关更新：scope={scope or 'ALL'} enabled={enabled}")
    return flags()


# ---------------- 写入 ----------------
def _prefix(scope: str, level: str) -> str:
    base = SCOPES.get(scope, scope)
    mark = _LEVEL_MARK.get(level, "")
    return f"[{base}{mark}]"


def _flatten(v: object, limit: int = _MAX_MSG) -> str:
    """把外部文本压成一行并截长 —— 换行会被用来伪造整行日志，必须在这里消灭。"""
    s = str(v if v is not None else "")
    s = s.replace("\r", " ").replace("\n", "↵")
    return s[:limit] + "…" if len(s) > limit else s


def dbg(scope: str, msg: str, level: str = "info", **fields) -> None:
    """写一条调试日志（未开启则立即返回；任何异常静默）。"""
    try:
        if not is_enabled(scope):
            return
        lv = str(level or "info").lower()
        if lv not in _LEVEL_RANK:
            lv = "info"
        text = str(msg)
        if len(text) > _MAX_MSG:
            text = text[:_MAX_MSG] + "…"
        line = f"{time.strftime('%H:%M:%S')} {_prefix(scope, lv)} {text}"
        if lv in ("warn", "error"):
            line = f"{line}  <{lv.upper()}>"
        if fields:
            try:
                kv = " ".join(f"{k}={v}" for k, v in list(fields.items())[:20])
                if len(kv) > 600:
                    kv = kv[:600] + "…"
                line += f"  ({kv})"
            except Exception:  # noqa: BLE001
                pass
        # 级别过滤用：行尾固定带一个不可见排序字段，另存到 ring 的元数据
        rec = {"line": line, "level": lv, "ts": time.strftime("%Y-%m-%d %H:%M:%S")}
        with _LOCK:
            ring = _RINGS.get(scope)
            if ring is None:
                ring = deque(maxlen=_RING_MAX)
                _RINGS[scope] = ring
            ring.append(rec)
        p = _log_path(scope)
        if p is not None:
            with open(p, "a", encoding="utf-8") as f:
                f.write(f"[{rec['ts']}] {line}\n")
            try:
                if p.stat().st_size > _FILE_MAX_BYTES:
                    tail = p.read_text(encoding="utf-8", errors="ignore")[-int(_FILE_MAX_BYTES * 0.75):]
                    p.write_text("…（更早日志已截断）\n" + tail, encoding="utf-8")
            except OSError:
                pass
    except Exception as _e:  # noqa: BLE001 —— 调试日志绝不影响业务
        logger.debug(f"[debug] 调试日志写入失败（Debug 通道可能无声，业务不受影响）: {type(_e).__name__}: {_e}")


def push(scope: str, msg: str, level: str = "info", **fields) -> None:
    """前端/公开页动作打点（如"点了重建按钮"），进同一时间线，前缀加 [UI]。

    ★ 2026-11-02：这个函数现在是**唯一的对外输入边界** —— /debug/push 端点改成免登录
      （公开页访客没有 admin token，详见该端点注释），所以此处必须自己把住三道门：
        · scope 白名单：不在 SCOPES 里直接丢。既防止伪造未知功能域，也因为
          `_log_path()` 把 scope 直接拼成文件名（`"../../x"` 会被当路径写出去）；
        · 消息压平：\\r\\n 换成可见符，否则客户端能用换行伪造整行日志（日志注入）；
        · 限流：60s 窗口内超过 _PUSH_LIMIT 条就丢弃并计数，防刷爆 ring/文件。
    """
    if scope not in SCOPES:
        return
    now = time.time()
    with _LOCK:
        if now - _PUSH_STATE["start"] >= _PUSH_WINDOW_SEC:
            _PUSH_STATE["start"] = now
            _PUSH_STATE["count"] = 0
        _PUSH_STATE["count"] += 1
        if _PUSH_STATE["count"] > _PUSH_LIMIT:
            _PUSH_STATE["dropped"] += 1
            return
    text = _flatten(msg)
    safe_fields = {str(k)[:40]: _flatten(v, 200) for k, v in list(fields.items())[:20]}
    dbg(scope, f"[UI] {text}", level=level, **safe_fields)


@contextmanager
def log_scope(scope: str, name: str, level: str = "info", **fields):
    """代码块进出/耗时/异常自动记录 —— 后续按界面接入只需包一层。

        with log_scope("collision", "重建碰撞体", model_id=mid):
            ...
    """
    t0 = time.time()
    dbg(scope, f"▶ {name} 开始", level=level, **fields)
    try:
        yield
        dbg(scope, f"■ {name} 结束（{time.time() - t0:.2f}s）", level=level)
    except Exception as e:  # noqa: BLE001
        dbg(scope, f"✖ {name} 异常（{time.time() - t0:.2f}s）: {type(e).__name__}: {e}",
            level="error")
        raise


# ---------------- 读取 ----------------
def _collect(scope: str) -> list:
    """某功能域的完整日志行（文件为底 + 内存里尚未落盘的新行，按时间戳去重）。"""
    file_rows: list[dict] = []
    p = _log_path(scope)
    if p is not None and p.exists():
        try:
            for raw in p.read_text(encoding="utf-8", errors="ignore").splitlines():
                lv = "error" if "<ERROR>" in raw else "warn" if "<WARN>" in raw else "info"
                file_rows.append({"line": raw, "level": lv, "ts": ""})
        except OSError:
            file_rows = []
    ring = list(_RINGS.get(scope) or [])
    if not ring:
        return file_rows
    recent_texts = [r["line"] for r in file_rows[-_RING_MAX:]]
    extras = [r for r in ring if not any(r["line"] in t for t in recent_texts)]
    return file_rows + extras


def query(scope: str = "", keyword: str = "", lines: int = 300,
          level: str = "") -> dict:
    """查询调试日志：文件为底 + 内存补新；支持 scope / 关键字 / 级别 过滤。"""
    _load_flags()
    scope = (scope or "").strip()
    lines = max(1, min(2000, int(lines or 300)))
    lv = str(level or "").strip().lower()
    min_rank = _LEVEL_RANK.get(lv, 0)

    src = ""
    if scope:
        recs = _collect(scope)
        p = _log_path(scope)
        src = (str(p) if p is not None and p.exists() else "memory")
        if _RINGS.get(scope):
            src += "(+memory)"
    else:
        recs = []
        for sc in SCOPES:
            recs.extend(_collect(sc))
        src = "file+memory(all)"

    if min_rank:
        recs = [r for r in recs if _LEVEL_RANK.get(r.get("level", "info"), 20) >= min_rank]
    if keyword:
        kw = keyword.lower()
        recs = [r for r in recs if kw in str(r.get("line", "")).lower()]

    # 按行首/日期里的 HH:MM:SS 排序（文件行带日期前缀）
    import re as _re

    def _ts(r: dict) -> str:
        m = _re.search(r"(\d{2}:\d{2}:\d{2})", str(r.get("line", "")))
        return m.group(1) if m else ""

    recs.sort(key=_ts)
    tail = recs[-lines:]
    return {
        "scope": scope,
        "keyword": keyword,
        "level": lv,
        "source": src,
        "total": len(recs),
        "counts": {
            "warn": sum(1 for r in recs if r.get("level") == "warn"),
            "error": sum(1 for r in recs if r.get("level") == "error"),
        },
        "scopes": {k: SCOPES.get(k, k) for k in SCOPES},
        "flags": flags(),
        "lines": [r.get("line", "") for r in tail],
        "levels": list(LEVELS),
    }


def clear(scope: str = "") -> dict:
    """清空缓冲与文件（scope 为空 = 全部）。"""
    with _LOCK:
        if scope:
            _RINGS.pop(scope, None)
            p = _log_path(scope)
            try:
                if p is not None and p.exists():
                    p.unlink()
            except OSError:
                pass
        else:
            _RINGS.clear()
            d = _debug_dir()
            if d is not None:
                for f in d.glob("*.log"):
                    try:
                        f.unlink(missing_ok=True)
                    except OSError:
                        pass
    return {"cleared": scope or "ALL"}


def cleanup_old(days: int = _KEEP_DAYS) -> int:
    """启动时清理 N 天前的 Debug 日志文件（防无限增长）。"""
    removed = 0
    d = _debug_dir()
    if d is None:
        return 0
    cutoff = time.time() - max(1, days) * 86400
    for f in d.glob("*.log"):
        try:
            if f.stat().st_mtime < cutoff:
                f.unlink(missing_ok=True)
                removed += 1
        except OSError:
            continue
    if removed:
        logger.info(f"[debug] 已清理 {removed} 个 {days} 天前的调试日志")
    return removed
