# -*- coding: utf-8 -*-
"""临时产物清理（outputs/ 目录：扫描 / 手动清理 / 按保留期自动清理）

背景（用户 2026-11-12）：`D:\\HBuilderProjects\\web3D\\outputs` 涨到 **77GB / 24 万个文件**，
根因是探针每次 headed 运行都会生成一个 Chrome profile（`outputs/_probe/cdp-profile/run-*`，
每个 300~850MB），异常退出时没人清。

本模块做的事：
  · 扫描：总大小 / 文件数 / 按天龄分桶 / 每个一级子目录体积与最旧时间 / 可清理量；
  · 清理：只删 `outputs/` 内、mtime 早于保留期的**文件**（不跟符号链接、不删根目录，
    删空目录）、默认先 dry_run 预览；所有删除逐条留痕；
  · 设置：enabled / retention_days（默认 7，用户口径"一周或半个月"）/ 告警阈值 warn_gb / critical_gb；
  · 自动：每天一次，仅当总体积超过 warn_gb 时按保留期清理（不会无事找事）。

边界：只碰 outputs/；绝不删 outputs 之外的路径；被占用/权限不足的文件只记错误不中断。
"""
import json
import logging
import os
import sqlite3
import threading
import time
from datetime import datetime
from pathlib import Path
from typing import Optional

from app.config import settings as app_settings

logger = logging.getLogger(__name__)

DB = Path(__file__).resolve().parents[3] / "backend" / "web3d.db"
OUTPUTS_ROOT = Path(app_settings.PROJECT_ROOT) / "outputs"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS outputs_cleanup_settings (
  id             INTEGER PRIMARY KEY CHECK (id = 1),
  enabled        INTEGER DEFAULT 1,
  retention_days INTEGER DEFAULT 7,
  warn_gb        REAL    DEFAULT 10,
  critical_gb    REAL    DEFAULT 30,
  last_run_at    TEXT,
  last_result    TEXT
);
INSERT OR IGNORE INTO outputs_cleanup_settings(id) VALUES(1);
"""

SIZE_BUCKETS = [(0, 1, "1天内"), (1, 7, "1-7天"), (7, 15, "7-15天"), (15, 30, "15-30天"), (30, 10**9, "30天以上")]

_inited = False
_cache: dict = {"ts": 0.0, "data": None}
_scan_lock = threading.Lock()
CACHE_SEC = 60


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
        logger.warning("[outputs_cleanup] init 失败：%s", e)
        return False


# ───────────────────────────── 设置 ─────────────────────────────
def get_settings() -> dict:
    if not init():
        return {"enabled": True, "retention_days": 7, "warn_gb": 10, "critical_gb": 30,
                "last_run_at": None, "last_result": None}
    try:
        c = _conn(ro=True)
        try:
            r = c.execute("SELECT * FROM outputs_cleanup_settings WHERE id=1").fetchone()
            if not r:
                return {"enabled": True, "retention_days": 7, "warn_gb": 10, "critical_gb": 30,
                        "last_run_at": None, "last_result": None}
            d = dict(r)
            d["enabled"] = bool(d.get("enabled"))
            try:
                d["last_result"] = json.loads(d.get("last_result") or "null")
            except Exception:  # noqa: BLE001
                d["last_result"] = None
            return d
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return {"enabled": True, "retention_days": 7, "warn_gb": 10, "critical_gb": 30,
                "last_run_at": None, "last_result": None}


def update_settings(*, enabled: Optional[bool] = None, retention_days: Optional[int] = None,
                    warn_gb: Optional[float] = None, critical_gb: Optional[float] = None) -> dict:
    if not init():
        raise RuntimeError("清理设置库不可用")
    cur = get_settings()
    enabled = cur["enabled"] if enabled is None else bool(enabled)
    retention_days = cur["retention_days"] if retention_days is None else int(retention_days)
    warn_gb = cur["warn_gb"] if warn_gb is None else float(warn_gb)
    critical_gb = cur["critical_gb"] if critical_gb is None else float(critical_gb)
    if not (1 <= retention_days <= 90):
        raise ValueError("retention_days 必须在 1~90 之间")
    if warn_gb < 0 or critical_gb < warn_gb:
        raise ValueError("阈值不合法：需 0 ≤ warn_gb ≤ critical_gb")
    c = _conn()
    try:
        c.execute("UPDATE outputs_cleanup_settings SET enabled=?, retention_days=?, warn_gb=?, critical_gb=? WHERE id=1",
                  (1 if enabled else 0, retention_days, warn_gb, critical_gb))
        c.commit()
    finally:
        c.close()
    _cache["ts"] = 0
    return get_settings()


# ───────────────────────────── 扫描 ─────────────────────────────
def _root() -> Path:
    return Path(OUTPUTS_ROOT).resolve()


MIN_SANE_TS = 946684800  # 2000-01-01：Chrome profile 里有 1601/1980 的占位时间戳，展示时视为"未知"


def _human_mtime(ts: float) -> str:
    if not ts or ts < MIN_SANE_TS:
        return ""
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M:%S")


def scan(force: bool = False) -> dict:
    """扫描 outputs/：体积、文件数、按龄分桶、一级子目录、可清理量（默认 60s 缓存）。"""
    now = time.time()
    if not force and _cache["data"] and now - _cache["ts"] < CACHE_SEC:
        return _cache["data"]
    with _scan_lock:
        if not force and _cache["data"] and now - _cache["ts"] < CACHE_SEC:
            return _cache["data"]
        root = _root()
        retention = int(get_settings().get("retention_days") or 7)
        cutoff = now - retention * 86400
        data = {
            "root": str(root), "exists": root.is_dir(), "scanned_at": _now(),
            "total_bytes": 0, "total_files": 0, "total_dirs": 0,
            "oldest_mtime": 0.0, "newest_mtime": 0.0,
            "buckets": [], "top": [], "reclaimable_bytes": 0, "reclaimable_files": 0,
            "retention_days": retention,
        }
        if not root.is_dir():
            _cache.update(ts=now, data=data)
            return data
        bucket_bytes = [0] * len(SIZE_BUCKETS)
        bucket_files = [0] * len(SIZE_BUCKETS)
        top: dict = {}
        try:
            for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
                dirnames[:] = [d for d in dirnames if not os.path.islink(os.path.join(dirpath, d))]
                data["total_dirs"] += 1
                rel = os.path.relpath(dirpath, root)
                head = rel.split(os.sep)[0] if rel != "." else "."
                if head not in top:
                    top[head] = {"name": head, "bytes": 0, "files": 0, "oldest_mtime": 0.0, "newest_mtime": 0.0}
                for fn in filenames:
                    p = os.path.join(dirpath, fn)
                    try:
                        st = os.stat(p, follow_symlinks=False)
                    except OSError:
                        continue
                    size, mt = st.st_size, st.st_mtime
                    data["total_files"] += 1
                    data["total_bytes"] += size
                    data["oldest_mtime"] = mt if not data["oldest_mtime"] else min(data["oldest_mtime"], mt)
                    data["newest_mtime"] = max(data["newest_mtime"], mt)
                    age_days = (now - mt) / 86400
                    for i, (lo, hi, _label) in enumerate(SIZE_BUCKETS):
                        if lo <= age_days < hi:
                            bucket_bytes[i] += size
                            bucket_files[i] += 1
                            break
                    if mt < cutoff:
                        data["reclaimable_bytes"] += size
                        data["reclaimable_files"] += 1
                    t = top[head]
                    t["bytes"] += size
                    t["files"] += 1
                    t["oldest_mtime"] = mt if not t["oldest_mtime"] else min(t["oldest_mtime"], mt)
                    t["newest_mtime"] = max(t["newest_mtime"], mt)
        except Exception as e:  # noqa: BLE001
            logger.warning("[outputs_cleanup] 扫描异常：%s", e)
        data["buckets"] = [
            {"label": label, "bytes": bucket_bytes[i], "files": bucket_files[i]}
            for i, (_lo, _hi, label) in enumerate(SIZE_BUCKETS)
        ]
        data["top"] = sorted(
            [{**v, "name": "（根目录）" if v["name"] == "." else v["name"],
              "oldest": _human_mtime(v.pop("oldest_mtime")), "newest": _human_mtime(v.pop("newest_mtime"))}
             for v in top.values() if v["files"] > 0],
            key=lambda x: -x["bytes"],
        )[:30]
        data["oldest"] = _human_mtime(data.pop("oldest_mtime"))
        data["newest"] = _human_mtime(data.pop("newest_mtime"))
        _cache.update(ts=now, data=data)
        return data


# ───────────────────────────── 清理 ─────────────────────────────
def cleanup(dry_run: bool = True, retention_days: Optional[int] = None,
            max_delete_files: int = 200000) -> dict:
    """删除 outputs/ 内 mtime 早于保留期的文件；dry_run 只统计不删。"""
    st = get_settings()
    days = int(retention_days if retention_days is not None else st.get("retention_days") or 7)
    if not (1 <= days <= 90):
        raise ValueError("retention_days 必须在 1~90 之间")
    root = _root()
    if not root.is_dir():
        return {"ok": True, "dry_run": dry_run, "deleted_files": 0, "deleted_dirs": 0,
                "freed_bytes": 0, "errors": [], "root": str(root), "exists": False}
    cutoff = time.time() - days * 86400
    deleted = dirs_removed = freed = 0
    errors: list = []
    samples: list = []
    hit_cap = False

    for dirpath, dirnames, filenames in os.walk(root, topdown=False, followlinks=False):
        for fn in filenames:
            p = os.path.join(dirpath, fn)
            try:
                if os.path.islink(p):
                    continue
                mt = os.stat(p, follow_symlinks=False).st_mtime
                if mt >= cutoff:
                    continue
                if deleted >= max_delete_files:
                    hit_cap = True
                    break
                size = os.path.getsize(p)
                if len(samples) < 10:
                    samples.append(os.path.relpath(p, root))
                if not dry_run:
                    os.remove(p)
                deleted += 1
                freed += size
            except OSError as e:
                if len(errors) < 20:
                    errors.append(f"{os.path.relpath(p, root)}: {e}")
        if hit_cap:
            break
        if dirpath != str(root):
            try:
                if not os.listdir(dirpath):
                    if not dry_run:
                        os.rmdir(dirpath)
                    dirs_removed += 1
            except OSError:
                pass

    result = {
        "ok": not errors, "dry_run": dry_run, "retention_days": days,
        "cutoff": datetime.fromtimestamp(cutoff).strftime("%Y-%m-%d %H:%M:%S"),
        "deleted_files": deleted, "deleted_dirs": dirs_removed, "freed_bytes": freed,
        "errors": errors, "samples": samples, "hit_cap": hit_cap,
        "finished_at": _now(), "root": str(root), "exists": True,
    }
    if not dry_run:
        try:
            c = _conn()
            try:
                c.execute("UPDATE outputs_cleanup_settings SET last_run_at=?, last_result=? WHERE id=1",
                          (result["finished_at"], json.dumps(result, ensure_ascii=False)[:4000]))
                c.commit()
            finally:
                c.close()
            _cache["ts"] = 0
        except Exception as e:  # noqa: BLE001
            logger.warning("[outputs_cleanup] 记录清理结果失败：%s", e)
    return result


def run_auto() -> Optional[dict]:
    """每日自动清理：仅当总体积 ≥ warn_gb 时才按保留期清理；返回结果或 None（跳过）。"""
    st = get_settings()
    if not st.get("enabled"):
        return None
    s = scan()
    if not s.get("exists"):
        return None
    warn_val = st.get("warn_gb")
    warn = float(10 if warn_val is None else warn_val) * 1024 ** 3
    if s["total_bytes"] < warn:
        return None
    ret_val = st.get("retention_days")
    res = cleanup(dry_run=False, retention_days=int(7 if ret_val is None else ret_val))
    logger.info("[outputs_cleanup] 自动清理：删除 %s 个文件/释放 %.2fGB（保留 %s 天）",
                res.get("deleted_files"), res.get("freed_bytes", 0) / 1024 ** 3, res.get("retention_days"))
    return res
