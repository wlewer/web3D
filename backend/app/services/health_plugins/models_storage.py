# -*- coding: utf-8 -*-
"""插件：models/ 目录里的半成品与遗留（只报告；全量扫描+修复才隔离）

巡检口径（2026-11-13）：
  · 占位/截断文件：<1KB 的模型文件（如 37 字节 .splat），且无任何 DB 引用；
  · 无引用大文件：根层 >1MB、没有被 models_3d / supersplat_tasks / opensplat_tasks 引用；
  · LOD 暂存残留：`converted/<模型>/_lod_tmp`——父目录已有 lod-meta.json（说明产物已发布），
    暂存里的中间 PLY 不再需要（未发布的失败缓存只报告，保留重试加速）；
  · 无引用 supersplat 目录：既无任务记录也无模型 URL 引用；
  · 备份目录 `_bak_*`：只报告，永远不自动动。
处置：普通巡检只报告；**全量扫描 + 修复**才把可隔离项移动到 models/_orphan_quarantine/<日期>/
（可逆，带 MANIFEST.json）。**永不删除文件**；被引用的一个都不动。
"""
from app.services.platform_health import register_check, Ctx
from app.services import models_storage as ms


@register_check("models_storage", scope="pipeline", order=31, fixable=True,
                fixer="quarantine_models_orphans",
                title="models/ 半成品与遗留（可隔离）", default_severity="low",
                module="模型资产 / 存储", route="/admin/models", entry="ModelList",
                description="按 DB 真源核对 models/：无引用占位/大文件、LOD 暂存残留、无引用 supersplat 目录；"
                            "累计体积告警。全量扫描+修复时移动到 models/_orphan_quarantine/（可逆）。",
                boundary="只移动「无引用且过冷静期」的条目到隔离区；被 models_3d/supersplat_tasks/opensplat_tasks "
                         "引用的、以及 _bak_* 备份一律不动；永不删除文件；普通巡检只报告。")
def check_models_storage(ctx: Ctx) -> list:
    try:
        rep = ms.audit()
    except Exception as e:  # noqa: BLE001 —— 审计失败必须如实报，不能假绿
        return [{"kind": "cannot_verify", "severity": "medium", "subject": "models_storage",
                 "detail": f"models/ 审计失败（{type(e).__name__}: {e}）⇒ 无法判断半成品"}]
    cats = rep["categories"]
    out = []

    def _sum(cat):
        return sum(i["mb"] for i in cats.get(cat, []))

    if cats["placeholder"]:
        out.append({"kind": "models_placeholder", "severity": "low", "subject": "models/",
                    "detail": f"{len(cats['placeholder'])} 个占位/截断模型文件（<1KB，如 37B .splat），"
                              f"无任何引用；合计 {_sum('placeholder'):.1f}MB",
                    "action": "可隔离（全量扫描+修复）"})
    if cats["orphan_file"]:
        top = sorted(cats["orphan_file"], key=lambda x: -x["mb"])[:3]
        out.append({"kind": "models_orphan", "severity": "medium" if _sum("orphan_file") >= 512 else "low",
                    "subject": "models/",
                    "detail": f"{len(cats['orphan_file'])} 个无引用大文件 / {_sum('orphan_file'):.0f}MB；"
                              f"大头：{'、'.join(f'{p['path'].split(chr(92))[-1]} {p['mb']:.0f}MB' for p in top)}",
                    "action": "可隔离（全量扫描+修复）"})
    if cats["supersplat_orphan"]:
        top = sorted(cats["supersplat_orphan"], key=lambda x: -x["mb"])[:3]
        out.append({"kind": "models_orphan", "severity": "medium" if _sum("supersplat_orphan") >= 512 else "low",
                    "subject": "models/supersplat",
                    "detail": f"{len(cats['supersplat_orphan'])} 个无任务/无模型引用的目录 / "
                              f"{_sum('supersplat_orphan'):.0f}MB；"
                              f"大头：{'、'.join(f'{p['path'].split(chr(92))[-1]} {p['mb']:.0f}MB' for p in top)}",
                    "action": "可隔离（全量扫描+修复）"})
    if cats["lod_staging"]:
        top = sorted(cats["lod_staging"], key=lambda x: -x["mb"])[:3]
        out.append({"kind": "lod_staging_orphan", "severity": "medium" if _sum("lod_staging") >= 1024 else "low",
                    "subject": "models/converted/*/_lod_tmp",
                    "detail": f"{len(cats['lod_staging'])} 个已发布模型仍残留 LOD 暂存 / "
                              f"{_sum('lod_staging') / 1024:.1f}GB（产物 lod-meta.json 已在，中间 PLY 不再需要）；"
                              f"大头：{'、'.join(f'{p['path'].split(chr(92))[-2]} {p['mb']:.0f}MB' for p in top)}",
                    "action": "可隔离（全量扫描+修复）"})
    if cats["lod_retry_cache"]:
        out.append({"kind": "lod_staging_orphan", "severity": "low", "subject": "models/converted/*/_lod_tmp",
                    "detail": f"{len(cats['lod_retry_cache'])} 个未发布模型的 LOD 暂存 / "
                              f"{_sum('lod_retry_cache'):.0f}MB（失败重试缓存，保留可加速重试）⇒ 仅提示",
                    "action": "保留（重试缓存），不自动隔离"})
    if cats.get("task_sources"):
        out.append({"kind": "models_backup", "severity": "low", "subject": "models/",
                    "detail": f"{len(cats['task_sources'])} 个转换任务的源文件（{_sum('task_sources'):.0f}MB）"
                              f"未被模型引用，但重试/重建要用 ⇒ 保留",
                    "action": "保留（任务源文件）"})
    if cats["backup_dirs"]:
        out.append({"kind": "models_backup", "severity": "low", "subject": "models/",
                    "detail": f"{len(cats['backup_dirs'])} 个 _bak_* 备份目录 / {_sum('backup_dirs'):.0f}MB"
                              f"（属人工备份，确认无用后手动清理）",
                    "action": "不自动处理"})

    if out and ctx.fix and ctx.deep:
        res = ms.quarantine()
        note = (f"已隔离 {len(res['moved'])} 项 / {res['moved_mb']:.0f}MB 到 {res['dest']}"
                if res["moved"] else "没有可隔离项")
        if res["failed"]:
            note += f"；{len(res['failed'])} 项失败（见 MANIFEST）"
        for it in out:
            if it.get("action", "").startswith("可隔离"):
                it["action"] = note
                it["fix_verified"] = res["ok"]
    return out
