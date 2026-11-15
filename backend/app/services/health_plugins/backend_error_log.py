# -*- coding: utf-8 -*-
"""插件：后端日志异常（增量扫描，只读新增部分）

为什么需要（2026-11-13 用户诉求）：后台日志里出现 Traceback/ERROR 时，应该自动变成一条可查的
巡检问题，而不是等人去翻 2MB 的 uvicorn.log。

成本控制（"避免过度扫描"）：
  · **增量**：每份日志记录字节游标（outputs/health_log_cursor.json），只读游标之后的内容；
  · 单次最多读 512KB（防止日志暴涨时拖慢巡检）；
  · 首次运行（无游标）直接跳到文件末尾，不把历史错误一次性刷出来；
  · 仅在落库巡检（persist=True）时推进游标；预览巡检只显示、不消费。
  · 缓存 60s，避免连续点"运行巡检"重复读盘。
"""
import hashlib
import json
import re
import time
from pathlib import Path
from typing import Optional

from app.services.platform_health import register_check, Ctx, ROOT

LOG_DIR = ROOT / "backend" / "logs"
STATE = ROOT / "outputs" / "health_log_cursor.json"
FILES = ("uvicorn.err.log", "uvicorn.log")
MAX_READ = 512 * 1024
TAIL_ON_FIRST = 2048           # 首次运行只从末尾 2KB 起算（几乎不会误报历史）
NOISE = re.compile(r"(sqlalchemy\.engine|findDOMNode is deprecated|\[antd:|UserWarning|"
                   r"DeprecationWarning|Killed|Restarting|Started reloader|Waiting for)", re.I)
TB_HEAD = "Traceback (most recent call last)"


def _load_state() -> dict:
    try:
        return json.loads(STATE.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}


def _save_state(st: dict) -> None:
    try:
        STATE.parent.mkdir(parents=True, exist_ok=True)
        STATE.write_text(json.dumps(st, ensure_ascii=False, indent=1), encoding="utf-8")
    except Exception:  # noqa: BLE001
        pass


def parse_errors(text: str) -> list:
    """纯函数（可单测）：从新增日志里提取 Traceback / ERROR 行，按签名归并计数。"""
    out: dict = {}
    lines = text.splitlines()
    i = 0
    while i < len(lines):
        ln = lines[i]
        if TB_HEAD in ln:
            block = []
            j = i + 1
            while j < len(lines) and (lines[j].startswith(" ") or lines[j].startswith("\t")
                                      or lines[j].strip() == ""):
                if lines[j].strip():
                    block.append(lines[j].strip())
                j += 1
            # 异常类型行（如 ValueError: bad）通常不带缩进，单独补上
            if (j < len(lines) and lines[j].strip() and TB_HEAD not in lines[j]
                    and not re.match(r"^\d{4}-\d\d-\d\d[ T]", lines[j])):
                block.append(lines[j].strip())
                j += 1
            sig = block[-1] if block else "Traceback（无堆栈）"
            key = hashlib.sha1(sig.encode("utf-8", "ignore")).hexdigest()[:12]
            item = out.setdefault(key, {"kind": "backend_traceback", "signature": sig[:200],
                                        "count": 0, "first": ln[:200]})
            item["count"] += 1
            i = j
            continue
        if re.search(r"\b(ERROR|CRITICAL)\b", ln) and not NOISE.search(ln):
            sig = re.sub(r"^\d{4}-\d\d-\d\d[ T][\d:,\.\-]+", "", ln).strip()[:200]
            key = hashlib.sha1(sig.encode("utf-8", "ignore")).hexdigest()[:12]
            item = out.setdefault(key, {"kind": "backend_error", "signature": sig,
                                        "count": 0, "first": ln[:200]})
            item["count"] += 1
        i += 1
    return list(out.values())


def _read_new(path: Path, st: dict, advance: bool) -> tuple:
    """读游标后的新内容；返回 (text, new_state)。首次运行跳到末尾附近，避免刷历史。"""
    key = str(path.name)
    try:
        size = path.stat().st_size
    except OSError:
        return "", st
    cur = st.get(key)
    if not isinstance(cur, int) or cur < 0 or cur > size:
        cur = max(0, size - TAIL_ON_FIRST)     # 首次/轮转/截断
    start = max(cur, size - MAX_READ)          # 单次最多读 512KB（日志暴涨保护）
    if start >= size:
        return "", st
    with path.open("rb") as f:
        f.seek(start)
        raw = f.read(min(MAX_READ, size - start))
    text = raw.decode("utf-8", "replace")
    if advance:
        st[key] = size
    return text, st


@register_check("backend_error_log", scope="backend", order=18, cache_ttl=60,
                title="后端日志异常（增量）", default_severity="medium",
                module="后端 / 日志", route="/admin/settings/platform-health",
                entry="PlatformHealthPage",
                description="增量扫描 backend/logs 的 Traceback/ERROR（只读游标之后、单次≤512KB）；"
                            "异常自动进问题台账，不用人工翻日志。",
                boundary="只读日志并推进游标；不改代码、不删日志；预览巡检只显示不消费。")
def check_backend_error_log(ctx: Ctx) -> list:
    if not LOG_DIR.is_dir():
        return []
    st = _load_state()
    items = []
    for name in FILES:
        p = LOG_DIR / name
        if not p.is_file():
            continue
        try:
            text, st = _read_new(p, st, advance=bool(ctx.persist and not ctx.fix))
        except Exception as e:  # noqa: BLE001
            return [{"kind": "cannot_verify", "severity": "low", "subject": "backend_error_log",
                     "detail": f"读取 {name} 失败（{type(e).__name__}: {e}）"}]
        for it in parse_errors(text):
            it["file"] = name
            items.append(it)
    if ctx.persist and not ctx.fix:
        _save_state(st)
    out = []
    for it in items[:10]:
        sev = "high" if it["kind"] == "backend_traceback" else "medium"
        out.append({"kind": it["kind"], "severity": sev, "subject": it["signature"][:60],
                    "detail": f"{it['file']}：{it['signature'][:120]}"
                              + (f"（新增 {it['count']} 次）" if it["count"] > 1 else "")})
    if len(items) > 10:
        out.append({"kind": "backend_error", "severity": "medium", "subject": "(更多)",
                    "detail": f"另有 {len(items) - 10} 类日志异常（同类已归并）"})
    return out
