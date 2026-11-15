# -*- coding: utf-8 -*-
"""models/ 存储审计：区分"被引用的真实资产"与"半成品/遗留"，只移动不删除。

为什么需要（2026-11-13 用户诉求）：
  models/ 96GB 里混着大量没人引用的文件：37 字节占位 .splat、失败的 output.ply、
  已发布后才残留的 `_lod_tmp` 中间件（实测 21.27GB）、无任务引用的 supersplat 目录…
  直接 `rm -rf` 风险极高（可能删到正在用的模型），所以这里：
    1) 以 **DB 真源** 构建"被引用路径集合"（models_3d / supersplat_tasks / opensplat_tasks）；
    2) 只把"确认无引用 + 过了冷静期"的条目**移动**到 models/_orphan_quarantine/<日期>/，
       附 MANIFEST.json，可原样移回；
    3) 备份目录（_bak_*）、失败任务的重试缓存（父目录还没有 lod-meta 的 _lod_tmp）一律只报告。

安全红线：任何被引用路径（含其父目录/子文件）都不在候选内；永不删除文件。
"""
import json
import os
import shutil
import sqlite3
import time
from datetime import datetime
from pathlib import Path
from typing import Optional
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[3]
MODELS = ROOT / "models"
CONVERTED = MODELS / "converted"
SUPERSPLAT = MODELS / "supersplat"
QUARANTINE = ROOT / "_quarantine" / "models"
DB = ROOT / "backend" / "web3d.db"

MIN_AGE_SEC = 2 * 3600          # 2 小时内写过的一律不动（可能在建造/下载）
BIG_FILE_MB = 1.0               # 根层"无引用文件"报告阈值
PLACEHOLDER_MAX = 1024          # <1KB 的模型文件视为占位/截断
MODEL_EXTS = {".splat", ".ply", ".sog", ".spz", ".glb", ".gltf", ".ksplat", ".rad"}


def _db(ro: bool = True) -> sqlite3.Connection:
    if ro:
        return sqlite3.connect(f"file:{DB}?mode=ro", uri=True, timeout=5)
    return sqlite3.connect(str(DB), timeout=10)


def _to_local(u: str) -> Optional[Path]:
    """把 DB 里的 URL / 绝对路径映射成本机路径（只认 models/ 与 backend/static）。"""
    if not u:
        return None
    s = unquote(str(u)).split("?")[0]
    if s.startswith("/static-models/"):
        return (MODELS / s[len("/static-models/"):]).resolve()
    if s.startswith("/supersplat-models/"):
        return (SUPERSPLAT / s[len("/supersplat-models/"):]).resolve()
    if s.startswith("/app/"):
        return (ROOT / "backend" / "static" / s[len("/app/"):]).resolve()
    p = Path(s)
    if p.is_absolute():
        try:
            return p.resolve()
        except OSError:
            return None
    return None


def referenced_paths() -> set:
    """DB 真源引用集合（模型资产 + 超分任务 + opensplat 产物）。"""
    refs: set = set()
    c = _db(True)
    try:
        for row in c.execute(
                "select model_url, stream_url, model_url_fallback, thumbnail_url from models_3d"):
            for u in row:
                p = _to_local(u)
                if p:
                    refs.add(p)
        for row in c.execute("select output_dir, ply_path from supersplat_tasks"):
            for u in row:
                p = _to_local(u)
                if p:
                    refs.add(p)
        for (u,) in c.execute("select result_url from opensplat_tasks"):
            p = _to_local(u)
            if p:
                refs.add(p)
    finally:
        c.close()
    return refs


def task_source_names() -> set:
    """转换任务的源文件名：这些"源 PLY/SOG"即使没被模型引用也要保留（重试/重建要用）。"""
    c = _db(True)
    try:
        return {str(r[0]).strip() for r in c.execute("select file_name from convert_tasks") if r[0]}
    finally:
        c.close()


def is_referenced(path: Path, refs: set) -> bool:
    """自身被引用，或它下面/上面有被引用的条目 ⇒ 保护。"""
    p = Path(path).resolve()
    if p in refs:
        return True
    pre = str(p) + os.sep
    return any(str(r).startswith(pre) for r in refs)


def _dir_stats(p: Path) -> tuple:
    size = 0
    files = 0
    try:
        for r, _ds, fs in os.walk(p):
            for f in fs:
                try:
                    size += os.path.getsize(os.path.join(r, f))
                    files += 1
                except OSError:
                    continue
    except OSError:
        pass
    return size, files


def _age_ok(p: Path, min_age: int = MIN_AGE_SEC) -> bool:
    try:
        return (time.time() - p.stat().st_mtime) >= min_age
    except OSError:
        return False


def audit() -> dict:
    """只读审计：返回分类清单（路径 + 体积 + 可否隔离）。"""
    refs = referenced_paths()
    sources = task_source_names()
    cats: dict[str, list] = {
        "placeholder": [],        # <1KB、无引用的模型文件（37B .splat 等）
        "orphan_file": [],        # 根层 >1MB 无引用文件
        "task_sources": [],       # 转换任务的源文件（仅提示，保留）
        "lod_staging": [],        # 产物已发布后残留的 _lod_tmp
        "lod_retry_cache": [],    # 父目录还没成品的 _lod_tmp（失败重试缓存，仅报告）
        "supersplat_orphan": [],  # 无任务/模型引用的 supersplat 目录
        "backup_dirs": [],        # 名字含 _bak 的备份（仅报告）
        "empty_dirs": [],         # 空目录
    }

    # 1) models 根层
    if MODELS.is_dir():
        for e in sorted(MODELS.iterdir()):
            if e.name in ("_orphan_quarantine",) or e.name.startswith("_"):
                if e.is_dir() and "_bak" in e.name.lower():
                    size, files = _dir_stats(e)
                    cats["backup_dirs"].append({"path": str(e), "mb": round(size / 1048576, 1),
                                                "files": files, "reclaimable": False})
                continue
            if is_referenced(e, refs):
                continue
            if e.is_file():
                size = e.stat().st_size
                ext = e.suffix.lower()
                if e.name in sources:
                    cats["task_sources"].append({"path": str(e), "mb": round(size / 1048576, 1),
                                                 "files": 1, "reclaimable": False})
                elif ext in MODEL_EXTS and size < PLACEHOLDER_MAX and _age_ok(e):
                    cats["placeholder"].append({"path": str(e), "mb": round(size / 1048576, 3),
                                                "files": 1, "reclaimable": True})
                elif size >= BIG_FILE_MB * 1048576 and _age_ok(e):
                    cats["orphan_file"].append({"path": str(e), "mb": round(size / 1048576, 1),
                                                "files": 1, "reclaimable": True})
            elif e.is_dir():
                size, files = _dir_stats(e)
                if files == 0 and _age_ok(e):
                    cats["empty_dirs"].append({"path": str(e), "mb": 0, "files": 0, "reclaimable": True})

    # 2) converted/*/_lod_tmp
    if CONVERTED.is_dir():
        for d in CONVERTED.iterdir():
            if not d.is_dir():
                continue
            tmp = d / "_lod_tmp"
            if not tmp.is_dir():
                continue
            size, files = _dir_stats(tmp)
            if not _age_ok(tmp, 600):        # 10 分钟内写过：可能在建造
                continue
            published = (d / "lod-meta.json").is_file()
            item = {"path": str(tmp), "mb": round(size / 1048576, 1), "files": files,
                    "reclaimable": published}
            cats["lod_staging" if published else "lod_retry_cache"].append(item)

    # 3) supersplat 子目录
    if SUPERSPLAT.is_dir():
        for d in SUPERSPLAT.iterdir():
            if not d.is_dir():
                continue
            if is_referenced(d, refs) or not _age_ok(d, 24 * 3600):
                continue
            size, files = _dir_stats(d)
            cats["supersplat_orphan"].append({"path": str(d), "mb": round(size / 1048576, 1),
                                              "files": files, "reclaimable": True})

    total_reclaim = sum(i["mb"] for k in ("placeholder", "orphan_file", "lod_staging",
                                          "supersplat_orphan", "empty_dirs") for i in cats[k])
    return {
        "checked_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "models_gb": None,
        "categories": cats,
        "reclaim_mb": round(total_reclaim, 1),
        "counts": {k: len(v) for k, v in cats.items()},
    }


def quarantine(categories: Optional[set] = None) -> dict:
    """把可隔离分类移动到 models/_orphan_quarantine/<日期>/（可逆），返回移动清单。"""
    cats = categories or {"placeholder", "orphan_file", "lod_staging", "supersplat_orphan", "empty_dirs"}
    rep = audit()
    dest = QUARANTINE / datetime.now().strftime("%Y%m%d-%H%M")
    moved, failed = [], []
    for cat in cats:
        for it in rep["categories"].get(cat, []):
            if not it.get("reclaimable"):
                continue
            src = Path(it["path"])
            target = dest / cat / src.name
            n = 2
            while target.exists():
                target = dest / cat / f"{src.name}-dup{n}"
                n += 1
            try:
                target.parent.mkdir(parents=True, exist_ok=True)
                shutil.move(str(src), str(target))
                moved.append({"category": cat, "from": str(src), "to": str(target),
                              "mb": it["mb"], "files": it["files"]})
            except Exception as e:  # noqa: BLE001 —— 单个失败不影响其余
                failed.append({"category": cat, "path": str(src), "error": f"{type(e).__name__}: {e}"[:150]})
    if moved:
        (dest / "MANIFEST.json").write_text(json.dumps({
            "moved_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
            "why": "models/ 无引用半成品/遗留（DB 真源核对，可原样移回）",
            "moved": moved, "failed": failed,
        }, ensure_ascii=False, indent=1), encoding="utf-8")
    return {"ok": not failed, "dest": str(dest) if moved else None,
            "moved": moved, "failed": failed,
            "moved_mb": round(sum(m["mb"] for m in moved), 1)}
