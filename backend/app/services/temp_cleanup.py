# -*- coding: utf-8 -*-
"""临时产物清理（多目录白名单 + 红线保护）

背景：outputs/ 曾 77GB（探针 Chrome profile）；另有 .work 641MB、vrlab 素材 1.3GB、
tests/data 150MB、backups 489MB、探针日志/截图等。用户要求：**大于 7 天的临时文件自动清理**，
但**绝不误删模型与重要代码**（红线）。

设计：
  · 只处理下方 `TARGETS` 白名单里的目录，路径必须解析在 PROJECT_ROOT 内；
  · **红线过滤（所有目标生效）**：代码扩展名、压缩包、业务文档（pptx/pdf/docx/xlsx）、
    数据库文件、任何 `models/` 路径 → 一律跳过，永不删除；
  · 三种模式：
      auto     —— 每日自动清理 + 可手动（仅删超过保留期的文件）
      manual   —— 只能手动点（tests/data 仅图片 / vrlab 素材 / 数据库备份仅 .bak 且保留最新 1 份）
      protected—— 只统计展示，绝不删除（vrlab-assets、模型目录、covers、scene-notes）
  · 每次真删落 last_run_at / last_result；失败逐条记录，不中断。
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
PROJECT_ROOT = Path(app_settings.PROJECT_ROOT).resolve()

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

# ── 目标白名单（相对 PROJECT_ROOT）──────────────────────────────
TARGETS = [
    {"key": "outputs", "label": "运行产物 outputs", "rel": "outputs", "mode": "auto"},
    {"key": "work", "label": "本地工作区 .work", "rel": ".work", "mode": "auto"},
    {"key": "fe_work", "label": "前端 .work", "rel": "src/web-frontend/.work", "mode": "auto"},
    {"key": "probe_logs", "label": "探针日志 scripts/.logs", "rel": "scripts/.logs", "mode": "auto",
     "include_ext": {".log", ".png", ".jpg", ".jpeg", ".json", ".txt"}},
    {"key": "fe_probe_logs", "label": "前端探针日志", "rel": "src/web-frontend/scripts/.logs", "mode": "auto"},
    {"key": "fe_test_out", "label": "前端测试截图", "rel": "src/web-frontend/tests/out", "mode": "auto",
     "include_ext": {".png", ".jpg", ".jpeg", ".webp"}},
    # ★ 2026-11-13：根 tests/out 实测 1.2GB（spatial/dust/closedloop 测试产物），此前不在白名单里，
    #   属于"没人管就会长"的污染源；只按保留期清，代码/脚本/模型一律不动。
    {"key": "tests_out", "label": "测试输出 tests/out", "rel": "tests/out", "mode": "auto"},
    {"key": "devlog", "label": "开发遥测 .devlog", "rel": ".devlog", "mode": "auto"},
    {"key": "quality_shots", "label": "质量截图 scripts/_quality-shots", "rel": "scripts/_quality-shots", "mode": "auto",
     "include_ext": {".png", ".jpg", ".jpeg", ".webp"}},
    {"key": "fe_quality_shots", "label": "前端质量截图", "rel": "src/web-frontend/scripts/_quality-shots",
     "mode": "auto", "include_ext": {".png", ".jpg", ".jpeg", ".webp"}},
    {"key": "lod_test", "label": "LOD 测试产物", "rel": "backend/static/_lod_test", "mode": "auto"},
    {"key": "lod_fast", "label": "LOD 快测产物", "rel": "backend/static/_lod_fast", "mode": "auto"},
    {"key": "sog_test", "label": "SOG 测试产物", "rel": "backend/static/_sog_test", "mode": "auto"},
    {"key": "viewer_demo", "label": "Viewer demo 产物", "rel": "backend/static/_viewer_demo", "mode": "auto"},
    {"key": "viewer_drs", "label": "Viewer DRS 产物", "rel": "backend/static/_viewer_drs", "mode": "auto"},
    {"key": "viewer_mobile", "label": "Viewer 移动端产物", "rel": "backend/static/_viewer_mobile", "mode": "auto"},

    # 只能手动（里面有脚本/清单/素材，自动删风险高）
    {"key": "tests_data", "label": "测试数据（仅图片）", "rel": "tests/data", "mode": "manual",
     "include_ext": {".png", ".jpg", ".jpeg", ".webp", ".bmp"}},
    {"key": "vrlab_sog", "label": "VR Lab 源素材（sog）", "rel": "src/web-frontend/public/vrlab-sog", "mode": "manual"},
    {"key": "vrlab_tiles", "label": "VR Lab 切片缓存", "rel": "src/web-frontend/public/vrlab-tiles", "mode": "manual"},
    {"key": "backups_db", "label": "数据库备份（仅 web3d.db.bak-*）", "rel": "backups", "mode": "manual",
     "allowed_name_prefix": "web3d.db.bak", "retention_days": 15, "keep_newest": 1},
]

# 只展示、绝不删除（红线）
PROTECTED = [
    {"key": "models", "label": "模型库（红线）", "rel": "models"},
    # ★ 2026-11-13：models 审计出的无引用半成品统一移到 _quarantine/models/（可原样移回），
    #   这里只统计展示，绝不自动删——删不删由人确认。
    {"key": "quarantine", "label": "模型隔离区 _quarantine（人工确认后清理）", "rel": "_quarantine"},
    {"key": "static_models", "label": "静态模型（红线）", "rel": "backend/static/models"},
    {"key": "covers", "label": "模型封面", "rel": "backend/static/covers"},
    {"key": "scene_notes", "label": "场景标注图", "rel": "backend/static/scene-notes"},
    {"key": "vrlab_assets", "label": "VR Lab 页面引用素材（GpuLabPage）", "rel": "src/web-frontend/public/vrlab-assets"},
    {"key": "lod_lab", "label": "LOD 实验测试资产（探针/文档引用）", "rel": "backend/static/_lod_lab"},
]

CODE_EXT = {
    ".py", ".pyc", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".vue", ".java", ".kt", ".go",
    ".rs", ".c", ".h", ".cpp", ".hpp", ".cs", ".rb", ".php", ".sh", ".ps1", ".bat", ".sql",
    ".yml", ".yaml", ".toml", ".gradle", ".xml", ".html", ".css", ".scss", ".map",
}
DOC_EXT = {".pptx", ".ppt", ".pdf", ".docx", ".doc", ".xlsx", ".xls", ".md", ".zip", ".rar", ".7z"}
DB_EXT = {".db", ".sqlite", ".sqlite3"}

SIZE_BUCKETS = [(0, 1, "1天内"), (1, 7, "1-7天"), (7, 15, "7-15天"), (15, 30, "15-30天"), (30, 10**9, "30天以上")]
MIN_SANE_TS = 946684800  # 2000-01-01；Chrome profile 里的 1601/1980 时间戳展示为"未知"

_inited = False
_scan_lock = threading.Lock()
_cache: dict = {"ts": 0.0, "data": None}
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
        logger.warning("[temp_cleanup] init 失败：%s", e)
        return False


def get_settings() -> dict:
    default = {"enabled": True, "retention_days": 7, "warn_gb": 10.0, "critical_gb": 30.0,
               "last_run_at": None, "last_result": None}
    if not init():
        return default
    try:
        c = _conn(ro=True)
        try:
            r = c.execute("SELECT * FROM outputs_cleanup_settings WHERE id=1").fetchone()
            if not r:
                return default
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
        return default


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
    _cache.update(ts=0, data=None)
    return get_settings()


def _human(ts: float) -> str:
    if not ts or ts < MIN_SANE_TS:
        return ""
    return datetime.fromtimestamp(ts).strftime("%Y-%m-%d %H:%M:%S")


def _root_of(rel: str) -> Path:
    return (PROJECT_ROOT / rel).resolve()


def _inside(path: Path, root: Path) -> bool:
    try:
        return os.path.commonpath([str(path), str(root)]) == str(root)
    except Exception:  # noqa: BLE001
        return False


def _denied_path(p: str) -> bool:
    low = p.replace("\\", "/").lower()
    return "/models/" in low or low.endswith("/models")


def _eligible(name: str, ext: str, target: dict, fullpath: str) -> bool:
    """红线过滤 + 目标扩展/文件名规则。"""
    if _denied_path(fullpath):
        return False
    if ext in CODE_EXT or ext in DOC_EXT or ext in DB_EXT:
        return False
    if name.endswith(".zip") or name.endswith(".db") or ".bak" in name and not target.get("allowed_name_prefix"):
        return False
    pre = target.get("allowed_name_prefix")
    if pre and not name.startswith(pre):
        return False
    inc = target.get("include_ext")
    if inc and ext not in inc:
        return False
    return True


def _scan_dir(root: Path, target: dict, cutoff: float) -> dict:
    data = {"exists": root.is_dir(), "bytes": 0, "files": 0, "oldest_mtime": 0.0,
            "newest_mtime": 0.0, "reclaimable_bytes": 0, "reclaimable_files": 0}
    if not data["exists"]:
        return data
    for dirpath, dirnames, filenames in os.walk(root, followlinks=False):
        dirnames[:] = [d for d in dirnames if not os.path.islink(os.path.join(dirpath, d))]
        for fn in filenames:
            p = os.path.join(dirpath, fn)
            try:
                if os.path.islink(p):
                    continue
                st = os.stat(p, follow_symlinks=False)
            except OSError:
                continue
            size, mt = st.st_size, st.st_mtime
            data["bytes"] += size
            data["files"] += 1
            data["oldest_mtime"] = mt if not data["oldest_mtime"] else min(data["oldest_mtime"], mt)
            data["newest_mtime"] = max(data["newest_mtime"], mt)
            ext = os.path.splitext(fn)[1].lower()
            if mt < cutoff and _eligible(fn, ext, target, p):
                data["reclaimable_bytes"] += size
                data["reclaimable_files"] += 1
    return data


def scan(force: bool = False) -> dict:
    now = time.time()
    if not force and _cache["data"] and now - _cache["ts"] < CACHE_SEC:
        return _cache["data"]
    with _scan_lock:
        if not force and _cache["data"] and now - _cache["ts"] < CACHE_SEC:
            return _cache["data"]
        st = get_settings()
        default_ret = int(st.get("retention_days") or 7)
        targets = []
        total_bytes = total_files = reclaim_bytes = 0
        for t in TARGETS:
            root = _root_of(t["rel"])
            ret = int(t.get("retention_days") or default_ret)
            cutoff = now - ret * 86400
            d = _scan_dir(root, t, cutoff)
            targets.append({
                "key": t["key"], "label": t["label"], "mode": t["mode"], "rel": t["rel"],
                "path": str(root), "retention_days": ret,
                "exists": d["exists"], "bytes": d["bytes"], "files": d["files"],
                "oldest": _human(d["oldest_mtime"]), "newest": _human(d["newest_mtime"]),
                "reclaimable_bytes": d["reclaimable_bytes"], "reclaimable_files": d["reclaimable_files"],
            })
            if t["mode"] in ("auto", "manual"):
                total_bytes += d["bytes"]
                total_files += d["files"]
                reclaim_bytes += d["reclaimable_bytes"]
        protected = []
        for p in PROTECTED:
            root = _root_of(p["rel"])
            d = _scan_dir(root, {"include_ext": None}, 0)  # cutoff=0：不统计可清理
            protected.append({"key": p["key"], "label": p["label"], "path": str(root),
                              "exists": d["exists"], "bytes": d["bytes"], "files": d["files"]})
        out = {
            "scanned_at": _now(), "root": str(PROJECT_ROOT),
            "total_bytes": total_bytes, "total_files": total_files,
            "reclaimable_bytes": reclaim_bytes,
            "targets": targets, "protected": protected, "settings": st,
        }
        _cache.update(ts=now, data=out)
        return out


def _cleanup_target(t: dict, root: Path, cutoff: float, dry_run: bool, max_files: int) -> dict:
    deleted = dirs_removed = freed = 0
    errors: list = []
    samples: list = []
    candidates = []
    if not root.is_dir():
        return {"deleted_files": 0, "deleted_dirs": 0, "freed_bytes": 0, "errors": [], "samples": []}
    for dirpath, dirnames, filenames in os.walk(root, topdown=False, followlinks=False):
        for fn in filenames:
            p = os.path.join(dirpath, fn)
            try:
                if os.path.islink(p):
                    continue
                st = os.stat(p, follow_symlinks=False)
                if st.st_mtime >= cutoff:
                    continue
                if not _eligible(fn, os.path.splitext(fn)[1].lower(), t, p):
                    continue
                candidates.append((p, st.st_size))
            except OSError:
                continue
    keep_newest = int(t.get("keep_newest") or 0)
    if keep_newest:
        # 保留"最新的 N 份"（按全部候选文件排序，而不是只按过期候选）：
        # 例如 backups 里最新的 .bak 仍在保留期内，也应占一个保留名额。
        all_eligible = []
        for dirpath, _dirnames, filenames in os.walk(root, followlinks=False):
            for fn in filenames:
                p2 = os.path.join(dirpath, fn)
                try:
                    if os.path.islink(p2):
                        continue
                    if not _eligible(fn, os.path.splitext(fn)[1].lower(), t, p2):
                        continue
                    all_eligible.append((p2, os.stat(p2, follow_symlinks=False).st_mtime))
                except OSError:
                    continue
        keep = {p2 for p2, _mt in sorted(all_eligible, key=lambda x: x[1], reverse=True)[:keep_newest]}
        candidates = [(p2, sz) for p2, sz in candidates if p2 not in keep]
    for p, size in candidates[:max_files]:
        if len(samples) < 10:
            samples.append(os.path.relpath(p, root))
        try:
            if not dry_run:
                os.remove(p)
            deleted += 1
            freed += size
        except OSError as e:
            if len(errors) < 20:
                errors.append(f"{os.path.relpath(p, root)}: {e}")
    if not dry_run:
        for dirpath, dirnames, filenames in os.walk(root, topdown=False, followlinks=False):
            if dirpath == str(root):
                continue
            try:
                if not os.listdir(dirpath):
                    os.rmdir(dirpath)
                    dirs_removed += 1
            except OSError:
                pass
    return {"deleted_files": deleted, "deleted_dirs": dirs_removed, "freed_bytes": freed,
            "errors": errors, "samples": samples}


def cleanup(target: str = "auto", dry_run: bool = True, retention_days: Optional[int] = None,
            max_delete_files: int = 200000) -> dict:
    """target=auto（全部 auto 目标）| 具体 key（auto/manual 均可）。"""
    st = get_settings()
    default_ret = int(retention_days if retention_days is not None else st.get("retention_days") or 7)
    if not (1 <= default_ret <= 90):
        raise ValueError("retention_days 必须在 1~90 之间")
    if target == "auto":
        chosen = [t for t in TARGETS if t["mode"] == "auto"]
    else:
        chosen = [t for t in TARGETS if t["key"] == target]
        if not chosen:
            raise ValueError(f"未知清理目标：{target}")
    results = []
    total_deleted = total_freed = total_dirs = 0
    all_errors: list = []
    for t in chosen:
        root = _root_of(t["rel"])
        ret = int(t.get("retention_days") or default_ret)
        cutoff = time.time() - ret * 86400
        r = _cleanup_target(t, root, cutoff, dry_run, max_delete_files)
        total_deleted += r["deleted_files"]
        total_freed += r["freed_bytes"]
        total_dirs += r["deleted_dirs"]
        all_errors.extend(r["errors"])
        results.append({"key": t["key"], "label": t["label"], "retention_days": ret, **r})
    out = {
        "ok": not all_errors, "dry_run": dry_run, "target": target,
        "deleted_files": total_deleted, "deleted_dirs": total_dirs, "freed_bytes": total_freed,
        "errors": all_errors[:50], "results": results,
        "finished_at": _now(),
    }
    if not dry_run:
        try:
            c = _conn()
            try:
                c.execute("UPDATE outputs_cleanup_settings SET last_run_at=?, last_result=? WHERE id=1",
                          (out["finished_at"], json.dumps(out, ensure_ascii=False)[:4000]))
                c.commit()
            finally:
                c.close()
            _cache.update(ts=0, data=None)
        except Exception as e:  # noqa: BLE001
            logger.warning("[temp_cleanup] 记录清理结果失败：%s", e)
    return out


def run_auto() -> Optional[dict]:
    st = get_settings()
    if not st.get("enabled"):
        return None
    data = scan()
    warn_raw = st.get("warn_gb")
    warn = float(10 if warn_raw is None else warn_raw) * 1024 ** 3
    if data["total_bytes"] < warn:
        return None
    res = cleanup(target="auto", dry_run=False)
    logger.info("[temp_cleanup] 自动清理：%s 个文件 / %.2fGB", res.get("deleted_files"), res.get("freed_bytes", 0) / 1024 ** 3)
    return res
