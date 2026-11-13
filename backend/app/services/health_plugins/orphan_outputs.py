# -*- coding: utf-8 -*-
"""插件：无主转换产物目录（models/converted 下没人引用的半成品/遗留）

为什么需要：删除模型时，之前只会删 DB 行，`models/converted/<目录>` 与在跑的 LOD 产物会留下来。
实测（2026-11-12）：248 个产物目录里有 **51 个既不被任何模型 URL 引用、也没有任务记录**，合计 1.35GB。
它们不会出现在模型列表里，却占着盘、也容易被误当成"模型文件"。

判据（只认磁盘 + DB 真源）：
  · 目录名既不在「模型 URL 解码后的 /converted/<name>/ 引用」里，也不在 convert_tasks.task_id 里；
  · 且目录最后写入超过 30 分钟（避免把正在建造的目录当垃圾）。
处置：仅当 `deep + fix`（全量扫描并修复）时，**移动到** models/_orphan_quarantine/<时间>/（可逆、留 MANIFEST），
从不删除文件；有引用的目录一律不动。
"""
import json
import shutil
import time
from datetime import datetime
from pathlib import Path
from urllib.parse import unquote

from app.services.platform_health import register_check, Ctx, ROOT, _db

CONVERTED = ROOT / "models" / "converted"
QUARANTINE = ROOT / "models" / "_orphan_quarantine"
RECENT_SEC = 30 * 60
WARN_GB = 1.0


def _refs() -> set:
    """被模型 URL 引用（URL 解码后取 /converted/<name>/ 段）或任务 id 命中的目录名。"""
    refs: set = set()
    c = _db(True)
    try:
        for (u,) in c.execute(
                "select model_url from models_3d union select stream_url from models_3d"
                " union select model_url_fallback from models_3d"):
            if not u:
                continue
            u = unquote(str(u))
            if "/converted/" in u:
                refs.add(u.split("/converted/", 1)[1].split("/", 1)[0])
        refs |= {r[0] for r in c.execute("select task_id from convert_tasks") if r[0]}
    finally:
        c.close()
    return refs


def orphan_dirs(refs: set, min_age_sec: int = RECENT_SEC) -> list:
    """纯函数（可单测）：返回 [(path, bytes, files)]，只含未被引用且非近期写入的目录。"""
    out = []
    if not CONVERTED.is_dir():
        return out
    now = time.time()
    for d in sorted(CONVERTED.iterdir()):
        if not d.is_dir() or d.name.startswith("_"):
            continue
        try:
            if (now - d.stat().st_mtime) < min_age_sec:
                continue
        except OSError:
            continue
        if d.name in refs:
            continue
        files, size = 0, 0
        try:
            for f in d.rglob("*"):
                if f.is_file():
                    files += 1
                    size += f.stat().st_size
        except OSError:
            pass
        out.append((d, size, files))
    return out


def _quarantine(dirs: list) -> tuple:
    dest = QUARANTINE / datetime.now().strftime("%Y%m%d-%H%M")
    dest.mkdir(parents=True, exist_ok=True)
    moved = []
    for p, size, files in dirs:
        target = dest / p.name
        n = 2
        while target.exists():
            target = dest / f"{p.name}-dup{n}"
            n += 1
        try:
            shutil.move(str(p), str(target))
            moved.append({"name": p.name, "mb": round(size / 1048576, 1), "files": files})
        except Exception as e:  # noqa: BLE001 —— 单个失败不影响其余，留痕即可
            moved.append({"name": p.name, "error": f"{type(e).__name__}: {e}"[:120]})
    (dest / "MANIFEST.json").write_text(json.dumps({
        "moved_at": datetime.now().strftime("%Y-%m-%d %H:%M:%S"),
        "why": "巡检：models/converted 下既不被模型引用也无任务记录的目录（可原样移回）",
        "items": moved,
    }, ensure_ascii=False, indent=1), encoding="utf-8")
    return True, f"已隔离 {len(moved)} 个无主目录到 {dest.relative_to(ROOT).as_posix()}/（可逆，见 MANIFEST.json）"


@register_check("orphan_outputs", scope="pipeline", order=29, fixable=True,
                fixer="quarantine_orphan_outputs",
                title="无主转换产物目录（可隔离）", default_severity="low",
                module="模型转换 / 产物存储", route="/admin/settings/model-convert",
                entry="ModelConvertPage",
                description="扫 models/converted 下既不被任何模型 URL 引用、也没有任务记录、且 30 分钟未写入的"
                            "目录（删模型/重传留下的半成品），累计体积告警；全量扫描+修复时隔离到 _orphan_quarantine。",
                boundary="只移动上述三类条件同时满足的目录到 models/_orphan_quarantine/（可逆，带 MANIFEST）；"
                         "从不删除文件；有模型引用或近期写入的目录绝不动；普通巡检只报告不移动。")
def check_orphan_outputs(ctx: Ctx) -> list:
    try:
        refs = _refs()
    except Exception as e:  # noqa: BLE001 —— 读不到库不能假绿
        return [{"kind": "cannot_verify", "severity": "medium", "subject": "orphan_outputs",
                 "detail": f"无法读取模型/任务表（{type(e).__name__}: {e}）⇒ 无主产物无法核对"}]
    dirs = orphan_dirs(refs)
    if not dirs:
        return []
    total_mb = sum(s for _, s, _ in dirs) / 1048576
    top = sorted(dirs, key=lambda x: -x[1])[:3]
    detail = (f"{len(dirs)} 个无主产物目录 / {total_mb:.0f}MB（既无模型引用也无任务记录，且 30 分钟未写入）；"
              f"大头：{'、'.join(f'{p.name[:18]} {s / 1048576:.0f}MB' for p, s, _ in top)}")
    it = {"kind": "orphan_outputs", "severity": "medium" if total_mb >= WARN_GB * 1024 else "low",
          "subject": "models/converted", "detail": detail}
    if ctx.fix and ctx.deep:
        ok, act = _quarantine(dirs)
        it["action"] = act
        it["fix_verified"] = ok
    elif ctx.fix:
        it["action"] = "需「全量扫描」模式才会移动隔离；本次只报告（避免普通巡检误动大目录）"
    else:
        it["action"] = "全量扫描+修复时隔离到 models/_orphan_quarantine/（可逆，不删除）"
    return [it]
