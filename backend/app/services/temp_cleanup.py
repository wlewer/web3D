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
import re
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
        # 备份目录混放无关归档（CRM 等），前缀约束目标只看顶层，避免递归无关大目录
        if target.get("allowed_name_prefix"):
            dirnames[:] = []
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


def scan(force: bool = False, include_protected: bool = True) -> dict:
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
        # 红线模型库可能有数十万文件；健康巡检不需要其体积时跳过，避免默认巡检被拖数分钟
        if include_protected:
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
        # 只缓存完整结果；部分扫描（巡检）不污染清理页的 protected 体积
        if include_protected:
            _cache.update(ts=now, data=out)
        return out


def _cleanup_target(t: dict, root: Path, cutoff: float, dry_run: bool, max_files: int) -> dict:
    deleted = dirs_removed = freed = 0
    errors: list = []
    samples: list = []
    candidates = []
    if not root.is_dir():
        return {"deleted_files": 0, "deleted_dirs": 0, "freed_bytes": 0, "errors": [], "samples": []}
    for dirpath, dirnames, filenames in os.walk(root, topdown=True, followlinks=False):
        if t.get("allowed_name_prefix"):
            dirnames[:] = []   # 备份只处理顶层匹配文件，同级可能有无关归档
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
        for dirpath, dirnames, filenames in os.walk(root, topdown=True, followlinks=False):
            if t.get("allowed_name_prefix"):
                dirnames[:] = []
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
    if not dry_run and not t.get("allowed_name_prefix"):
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



# ───────────────────────── 文件级清单（「可删除文件」页签）─────────────────────────
# 只在既有白名单内列举；脚本类额外允许"一次性探针脚本"，但必须未被文档/配置/其它脚本引用。
SCRIPT_ROOTS = [
    {"key": "scripts", "label": "一次性脚本 scripts", "rel": "scripts"},
    {"key": "fe_scripts", "label": "一次性脚本（前端）", "rel": "src/web-frontend/scripts"},
]
SCRIPT_EXT = {".mjs", ".js", ".cjs", ".py", ".ps1", ".bat", ".sh"}
# 只认明确的一次性命名；verify-*/build-* 等被文档或流程引用的不在此列
ONE_OFF_RE = re.compile(r"^_(tmp|probe|diag|shot|smoke|crash|patch)[-_.]", re.I)

_REF_CACHE: dict = {"ts": 0.0, "data": None}
_REF_TTL = 300.0


def _script_refs(force: bool = False) -> dict:
    """一次性脚本是否被引用：扫 文档 md / 各 package.json / 非一次性脚本与源码 的文本。

    返回 {相对路径: [引用它的文件...]}。只用于"删除前确认"。
    """
    now = time.time()
    if not force and _REF_CACHE["data"] is not None and now - _REF_CACHE["ts"] < _REF_TTL:
        return _REF_CACHE["data"]
    cands: dict = {}
    for sroot in SCRIPT_ROOTS:
        base = _root_of(sroot["rel"])
        if not base.is_dir():
            continue
        for dp, dns, fns in os.walk(base):
            dns[:] = [d for d in dns if d not in ("node_modules", "__pycache__", ".git")]
            for fn in fns:
                if ONE_OFF_RE.match(fn) and os.path.splitext(fn)[1].lower() in SCRIPT_EXT:
                    rel = os.path.relpath(os.path.join(dp, fn), PROJECT_ROOT).replace("\\", "/")
                    cands[rel] = []
    if not cands:
        _REF_CACHE.update(ts=now, data={})
        return {}
    scan_files: list = []
    for pat in ("README.md", "README.en.md", "package.json"):
        p = PROJECT_ROOT / pat
        if p.is_file():
            scan_files.append(p)
    for sub in ("src/web-frontend", "mobile-apps/capacitor-app", "services/splat-convert-service"):
        p = PROJECT_ROOT / sub / "package.json"
        if p.is_file():
            scan_files.append(p)
    docs = PROJECT_ROOT / "docs"
    if docs.is_dir():
        scan_files.extend(docs.rglob("*.md"))
    for sub in ("scripts", "src/web-frontend/scripts"):
        base = PROJECT_ROOT / sub
        if base.is_dir():
            for dp, dns, fns in os.walk(base):
                dns[:] = [d for d in dns if d not in ("node_modules", "__pycache__", ".logs")]
                for fn in fns:
                    if ONE_OFF_RE.match(fn):
                        continue          # 一次性脚本之间互相引用不算"被依赖"
                    if os.path.splitext(fn)[1].lower() in (SCRIPT_EXT | {".ts", ".tsx"}):
                        scan_files.append(Path(dp) / fn)
    base_names = {os.path.basename(rel): rel for rel in cands}
    for f in scan_files:
        try:
            txt = f.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for name, rel in base_names.items():
            if name in txt:
                cands[rel].append(str(f.relative_to(PROJECT_ROOT)).replace("\\", "/"))
    _REF_CACHE.update(ts=now, data=cands)
    return cands


def _iter_target_files():
    """产出 (path, size, mtime, target, cutoff, ext)。"""
    st = get_settings()
    default_ret = int(st.get("retention_days") or 7)
    for t in TARGETS:
        if t["mode"] not in ("auto", "manual"):
            continue
        root = _root_of(t["rel"])
        if not root.is_dir():
            continue
        ret = int(t.get("retention_days") or default_ret)
        cutoff = time.time() - ret * 86400
        for dp, dns, fns in os.walk(root, followlinks=False):
            dns[:] = [d for d in dns if not os.path.islink(os.path.join(dp, d))]
            for fn in fns:
                p = os.path.join(dp, fn)
                try:
                    if os.path.islink(p):
                        continue
                    stt = os.stat(p, follow_symlinks=False)
                except OSError:
                    continue
                ext = os.path.splitext(fn)[1].lower()
                if not _eligible(fn, ext, t, p):
                    continue
                yield p, stt.st_size, stt.st_mtime, t, cutoff, ext


def list_files(mode: str = "all", q: str = "", category: str = "",
               page: int = 1, page_size: int = 50, only_deletable: bool = False) -> dict:
    """文件级清单：临时/测试文件（按保留期）+ 一次性脚本（未被引用）。"""
    now = time.time()
    items: list = []
    if mode in ("all", "auto", "manual"):
        for p, size, mt, t, cutoff, _ext in _iter_target_files():
            if mode != "all" and t["mode"] != mode:
                continue
            if category and category != t["key"]:
                continue
            deletable = mt < cutoff
            items.append({
                "path": p, "rel": os.path.relpath(p, PROJECT_ROOT).replace("\\", "/"),
                "name": os.path.basename(p), "category": t["key"], "category_label": t["label"],
                "mode": t["mode"], "size": size, "mtime": datetime.fromtimestamp(mt).strftime("%Y-%m-%d %H:%M"),
                "age_days": round((now - mt) / 86400, 1), "deletable": deletable,
                "reason": "超过保留期" if deletable else f"未满 {t.get('retention_days') or 7} 天",
            })
    if mode in ("all", "script") and (not category or category in ("scripts", "fe_scripts")):
        refs = _script_refs()
        for sroot in SCRIPT_ROOTS:
            if category and category != sroot["key"]:
                continue
            base = _root_of(sroot["rel"])
            if not base.is_dir():
                continue
            for dp, dns, fns in os.walk(base):
                dns[:] = [d for d in dns if d not in ("node_modules", "__pycache__", ".git", ".logs")]
                for fn in fns:
                    if not ONE_OFF_RE.match(fn) or os.path.splitext(fn)[1].lower() not in SCRIPT_EXT:
                        continue
                    p = os.path.join(dp, fn)
                    rel = os.path.relpath(p, PROJECT_ROOT).replace("\\", "/")
                    try:
                        stt = os.stat(p)
                    except OSError:
                        continue
                    ref_by = refs.get(rel) or []
                    items.append({
                        "path": p, "rel": rel, "name": fn, "category": sroot["key"],
                        "category_label": sroot["label"], "mode": "script", "size": stt.st_size,
                        "mtime": datetime.fromtimestamp(stt.st_mtime).strftime("%Y-%m-%d %H:%M"),
                        "age_days": round((now - stt.st_mtime) / 86400, 1),
                        "deletable": not ref_by,
                        "reason": ("被引用，不可删：" + "、".join(ref_by[:2])) if ref_by else "一次性脚本（未被引用）",
                    })
    if q:
        ql = q.lower()
        items = [i for i in items if ql in i["rel"].lower() or ql in i["name"].lower()]
    if only_deletable:
        items = [i for i in items if i["deletable"]]
    del_items = [i for i in items if i["deletable"]]
    items.sort(key=lambda x: (not x["deletable"], -x["size"]))
    page = max(1, int(page))
    page_size = max(10, min(int(page_size), 500))
    start = (page - 1) * page_size
    return {
        "items": items[start:start + page_size], "total": len(items),
        "total_bytes": sum(i["size"] for i in items),
        "deletable_files": len(del_items), "deletable_bytes": sum(i["size"] for i in del_items),
        "page": page, "page_size": page_size,
        "scanned_at": _now(),
    }


def _check_deletable(p: Path) -> Optional[str]:
    """返回 None=可删；否则返回拒绝原因。规则与清单口径一致。"""
    p = p.resolve()
    if not _inside(p, PROJECT_ROOT):
        return "越界（不在项目目录内）"
    if _denied_path(str(p)):
        return "红线：模型目录永不删除"
    if not p.is_file():
        return "文件不存在"
    name = p.name
    ext = p.suffix.lower()
    st = get_settings()
    default_ret = int(st.get("retention_days") or 7)
    for t in TARGETS:
        if t["mode"] not in ("auto", "manual"):
            continue
        if _inside(p, _root_of(t["rel"])):
            if not _eligible(name, ext, t, str(p)):
                return "类型不在清理白名单（代码/文档/压缩包/数据库）"
            ret = int(t.get("retention_days") or default_ret)
            if p.stat().st_mtime >= time.time() - ret * 86400:
                return f"未超过保留期（{ret} 天）"
            return None
    for sroot in SCRIPT_ROOTS:
        if _inside(p, _root_of(sroot["rel"])):
            if not ONE_OFF_RE.match(name) or ext not in SCRIPT_EXT:
                return "不是一次性脚本（仅 _tmp/_probe/_diag/_shot/_smoke/_crash/_patch）"
            rel = os.path.relpath(str(p), PROJECT_ROOT).replace("\\", "/")
            ref_by = (_script_refs().get(rel) or [])
            if ref_by:
                return "被引用，不可删：" + "、".join(ref_by[:2])
            return None
    return "不在任何清理白名单内"


def cleanup_files(paths: Optional[list] = None, all_deletable: bool = True,
                  include_scripts: bool = False, dry_run: bool = True,
                  mode: str = "all", max_files: int = 20000) -> dict:
    """按文件清理（默认 dry-run）：path 列表优先；否则按清单批量。

    include_scripts=False 时批量清理不包含一次性脚本（脚本需明确勾选/显式包含）。
    """
    if paths:
        targets = [Path(x) if os.path.isabs(str(x)) else (PROJECT_ROOT / str(x)) for x in paths]
    else:
        rep = list_files(mode=mode, page=1, page_size=max_files, only_deletable=True)
        targets = [Path(i["path"]) for i in rep["items"] if include_scripts or i["mode"] != "script"]
    skipped: list = []
    deleted = freed = 0
    errors: list = []
    for p in targets[:max_files]:
        why = _check_deletable(p)
        if why:
            skipped.append({"path": str(p), "reason": why})
            continue
        try:
            size = p.stat().st_size
            if not dry_run:
                os.remove(p)
            deleted += 1
            freed += size
        except OSError as e:
            if len(errors) < 20:
                errors.append(f"{p.name}: {e}")
    if not dry_run:
        seen = set()
        for p in targets:
            root = p.parent
            while _inside(root, PROJECT_ROOT) and str(root) not in seen:
                seen.add(str(root))
                try:
                    if root.is_dir() and not any(root.iterdir()) and root.resolve() != PROJECT_ROOT:
                        root.rmdir()
                        root = root.parent
                        continue
                except OSError:
                    pass
                break
        try:
            c = _conn()
            try:
                c.execute("UPDATE outputs_cleanup_settings SET last_run_at=?, last_result=? WHERE id=1",
                          (_now(), json.dumps({"deleted_files": deleted, "freed_bytes": freed,
                                               "mode": "files", "skipped": len(skipped)},
                                              ensure_ascii=False)))
                c.commit()
            finally:
                c.close()
            _cache.update(ts=0, data=None)
        except Exception as e:  # noqa: BLE001
            logger.warning("[temp_cleanup] 记录文件清理结果失败：%s", e)
    return {"ok": not errors, "dry_run": dry_run, "deleted_files": deleted, "freed_bytes": freed,
            "skipped": skipped[:50], "skipped_count": len(skipped), "errors": errors[:20],
            "finished_at": _now()}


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
