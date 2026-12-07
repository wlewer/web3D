"""OpenSplat model-version archive and knowledge retrieval.

The archive deliberately keeps an immutable measurement snapshot next to
editable memory fields.  Re-syncing an artifact refreshes measurements but
never overwrites defects/corrections/next-step notes written by people or
agents.
"""
from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
from typing import Any, Optional

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.core.task_store import load_history_tasks
from app.models.dev_knowledge import DevModelRun

_PARAM_KEYS = (
    "source", "matcher", "sift_max_features", "sift_peak_threshold",
    "iters", "train_iters", "source_step", "refine_iters", "final_step",
    "densify_from", "densify_until", "mask_count", "max_image_size",
    "downscale_factor", "num_threads", "device", "image", "ssim_weight",
    "split_freq", "keep_checkpoints", "sh_degree_interval", "resume",
)
_DATA_KEYS = (
    "image_count", "mask_count", "colmap_registered", "colmap_points",
    "frame_source", "source_work_dir", "refine_source_ply", "import_package",
    "capture_session_id", "import_uid", "capture_family_key",
    "capture_manifest_sha256", "import_artifact_sha256", "input_kind",
    "colmap_warning", "duration_sec",
)
_QUALITY_KEYS = ("vertices", "rel_outliers", "d50", "p99", "abs3m", "knn_outlier_pct", "knn_p99_ratio", "steps_per_sec", "densify_max")

DIFF_GROUPS = {
    "data": ("输入与位姿", {
        "image_count": "输入帧数", "mask_count": "掩码帧数",
        "colmap_registered": "注册帧数", "colmap_points": "稀疏点",
        "frame_source": "素材来源", "duration_sec": "耗时(秒)",
    }),
    "params": ("训练参数", {
        "matcher": "匹配器", "iters": "目标迭代", "final_step": "实际完成步数",
        "train_iters": "初训步数", "source_step": "源步数",
        "refine_iters": "精修步数", "densify_from": "加密起点",
        "densify_until": "加密终点", "mask_count": "掩码数",
        "max_image_size": "最大边长", "downscale_factor": "缩放倍数",
        "num_threads": "线程数", "device": "设备", "image": "训练镜像",
        "ssim_weight": "SSIM 权重", "split_freq": "分裂频率",
        "sh_degree_interval": "SH 间隔",
    }),
    "quality": ("几何质量", {
        "vertices": "高斯数", "rel_outliers": "离群点占比(%)",
        "d50": "中位距离 d50", "p99": "p99 距离", "abs3m": "3m 外占比(%)",
    }),
    "refine_metrics": ("精修指标", {
        "SSIM_BEFORE": "SSIM 前", "SSIM_AFTER": "SSIM 后",
        "PSNR_BEFORE": "PSNR 前", "PSNR_AFTER": "PSNR 后",
        "SOURCE_GAUSS": "源高斯数", "OUTPUT_GAUSS": "输出高斯数",
        "EFFECTIVE_N": "有效步数", "IMPROVED": "判定提升",
    }),
    "holdout_eval": ("留出视角评测", {
        "psnr": "PSNR", "ssim": "SSIM", "lpips": "LPIPS",
    }),
}


def _to_dt(value: Any) -> Optional[datetime]:
    if value is None:
        return None
    if isinstance(value, datetime):
        return value
    text = str(value).strip()
    if not text:
        return None
    try:
        dt = datetime.fromisoformat(text.replace("Z", "+00:00"))
        if dt.tzinfo is not None:
            dt = dt.astimezone(timezone.utc).replace(tzinfo=None)
        return dt
    except ValueError:
        return None


def _read_ply_vertices(path: Path) -> Optional[int]:
    try:
        with path.open("rb") as fh:
            head = fh.read(4096).decode("ascii", errors="ignore")
        match = re.search(r"element\s+vertex\s+(\d+)", head)
        return int(match.group(1)) if match else None
    except OSError:
        return None


def _task_index() -> dict[str, dict]:
    rows: dict[str, dict] = {}
    for row in load_history_tasks():
        key = str(row.get("task_id") or row.get("uid") or "")
        if key:
            rows[key] = row
    return rows


async def _task_index_async() -> dict[str, dict]:
    rows = _task_index()
    try:
        from app.services.opensplat_db import list_tasks
        for row in await list_tasks(limit=2000):
            key = str(row.get("uid") or row.get("task_id") or "")
            if key:
                rows[key] = {**rows.get(key, {}), **row}
    except Exception:
        pass
    return rows


def _display_path(ply: Path) -> str:
    if not ply.exists():
        return ""
    try:
        return str(ply.relative_to(Path(settings.MODELS_DIR)))
    except ValueError:
        return str(ply)


def _snapshot(uid: str, meta: dict, task: dict | None, ply: Path) -> dict:
    task = task or {}
    metrics = task.get("metrics") or {}
    run_status = task.get("status") or ("completed" if meta.get("final_step") else "unknown")
    task_type = task.get("task_type") or ("refine" if meta.get("refine_source_ply") or uid.startswith("refine_") else "train")
    quality = dict(meta.get("quality") or {})
    if quality.get("vertices") is None:
        quality["vertices"] = _read_ply_vertices(ply)
    capture = {
        "session_id": meta.get("capture_session_id"),
        "import_uid": meta.get("import_uid") or meta.get("import_package"),
        "family_key": meta.get("capture_family_key"),
        "manifest_sha256": meta.get("capture_manifest_sha256"),
        "artifact_sha256": meta.get("import_artifact_sha256"),
        "input_kind": meta.get("input_kind"),
    }
    return {
        "data": {key: meta.get(key) for key in _DATA_KEYS if meta.get(key) is not None},
        "params": {key: meta.get(key) for key in _PARAM_KEYS if meta.get(key) is not None},
        "quality": {key: quality.get(key) for key in _QUALITY_KEYS if quality.get(key) is not None},
        "capture": {key: value for key, value in capture.items() if value},
        "holdout_eval": meta.get("holdout_eval") or {},
        "telemetry": meta.get("telemetry") or {},
        "refine_metrics": metrics,
        "task": {
            "status": run_status,
            "task_type": task_type,
            "message": task.get("message"),
            "device": task.get("device") or meta.get("device"),
            "iters": task.get("iters") or meta.get("iters"),
            "source_ply": task.get("source_ply"),
        },
        "artifacts": {
            "ply_size_mb": round(ply.stat().st_size / (1024 * 1024), 2) if ply.exists() else 0,
            "ply": _display_path(ply),
        },
    }


def _default_family(uid: str) -> str:
    if uid.startswith("refine_"):
        return uid[len("refine_"):]
    if uid.startswith("dragon"):
        return "dragon"
    return uid


def _artifact_paths(uid: str, models_dir: Path) -> tuple[Path, Path]:
    base = models_dir / uid
    return base.with_suffix(".ply"), Path(str(base) + ".meta.json")


async def sync_model_runs(
    db: AsyncSession,
    uids: list[str] | None = None,
    models_dir: Path | None = None,
) -> dict:
    """Idempotently import final model artifacts into the durable archive."""
    models_dir = Path(models_dir or settings.OPENSLAT_DIR)
    requested = {uid for uid in (uids or []) if uid}
    tasks = await _task_index_async()
    existing_rows = (await db.execute(select(DevModelRun))).scalars().all()
    existing = {row.uid: row for row in existing_rows}

    imported = updated = skipped = 0
    errors: list[str] = []
    meta_files = sorted(models_dir.glob("*.meta.json"))
    for meta_path in meta_files:
        uid = meta_path.name[: -len(".meta.json")]
        if uid.startswith("_") or (requested and uid not in requested):
            continue
        ply, _ = _artifact_paths(uid, models_dir)
        if not ply.exists():
            skipped += 1
            continue
        try:
            meta = json.loads(meta_path.read_text(encoding="utf-8", errors="replace"))
            if not isinstance(meta, dict):
                raise ValueError("meta is not an object")
            task = tasks.get(uid, {})
            snapshot = _snapshot(uid, meta, task, ply)
        except Exception as exc:  # artifact corruption must not abort the scan
            errors.append(f"{uid}: {type(exc).__name__}")
            continue

        family_key = str(meta.get("capture_family_key") or "").strip() or _default_family(uid)
        inherited_family = ""
        if uid.startswith("refine_"):
            source_uid = uid[len("refine_"):]
            source = existing.get(source_uid)
            if source and source.family_key:
                family_key = source.family_key
                inherited_family = source.family_key
        row = existing.get(uid)
        is_new = row is None
        if row is None:
            row = DevModelRun(uid=uid, family_key=family_key, version_label=uid)
            db.add(row)
            existing[uid] = row
        elif row.family_key in ("", uid) or (inherited_family and row.family_key == uid[len("refine_"):]):
            row.family_key = family_key
        row.engine = "opensplat"
        row.task_type = snapshot["task"]["task_type"] or "train"
        row.status = snapshot["task"]["status"] or "unknown"
        row.source_method = str(meta.get("source") or "")
        source_row = existing.get(uid[len("refine_"):]) if uid.startswith("refine_") else None
        row.capture_session_id = (
            meta.get("capture_session_id")
            or (source_row.capture_session_id if source_row else None)
            or row.capture_session_id
        )
        row.import_uid = (
            meta.get("import_uid") or meta.get("import_package")
            or (source_row.import_uid if source_row else None)
            or row.import_uid
        )
        row.parent_run_uid = meta.get("refine_source_ply") or row.parent_run_uid
        row.config_hash = hashlib.sha256(
            json.dumps(snapshot["params"], ensure_ascii=False, sort_keys=True).encode("utf-8")
        ).hexdigest()
        row.artifact_sha256 = (
            str(meta.get("import_artifact_sha256") or "")
            or (source_row.artifact_sha256 if source_row else "")
            or row.artifact_sha256
        )
        row.created_at = (_to_dt(meta.get("created_at")) or _to_dt(task.get("created_at"))
                          or datetime.now(timezone.utc))
        row.finished_at = _to_dt(task.get("finished_at")) or row.created_at
        row.duration_sec = int(meta.get("duration_sec") or 0) or row.duration_sec
        row.gaussians = snapshot["quality"].get("vertices")
        row.snapshot_json = snapshot
        if not row.version_label:
            row.version_label = uid
        imported += int(is_new)
        updated += int(not is_new)
    await db.commit()
    return {
        "imported": imported,
        "updated": updated,
        "skipped": skipped,
        "scanned": len(meta_files),
        "errors": errors,
    }


async def sync_model_runs_background(uids: list[str]) -> dict:
    """Archive finalized artifacts outside a request-scoped DB session."""
    from app.database import async_session_maker
    async with async_session_maker() as db:
        return await sync_model_runs(db, uids=uids)


def _value(snapshot: dict, group: str, key: str) -> Any:
    if group == "refine_metrics":
        return (snapshot.get("refine_metrics") or {}).get(key)
    return (snapshot.get(group) or {}).get(key)


def compare_snapshots(left: DevModelRun, right: DevModelRun) -> dict:
    """Return only meaningful, labeled changes between two archived versions."""
    changes: list[dict] = []
    for group, (group_label, labels) in DIFF_GROUPS.items():
        for key, label in labels.items():
            before = _value(left.snapshot_json or {}, group, key)
            after = _value(right.snapshot_json or {}, group, key)
            if before == after or (before in (None, "") and after in (None, "")):
                continue
            delta = None
            if isinstance(before, (int, float)) and isinstance(after, (int, float)) and not isinstance(before, bool):
                delta = round(after - before, 4)
            changes.append({
                "group": group, "group_label": group_label, "key": key,
                "label": label, "before": before, "after": after, "delta": delta,
            })
    return {
        "left": serialize_run(left),
        "right": serialize_run(right),
        "changes": changes,
    }


def serialize_run(run: DevModelRun) -> dict:
    snapshot = run.snapshot_json if isinstance(run.snapshot_json, dict) else {}
    return {
        "id": run.id,
        "uid": run.uid,
        "family_key": run.family_key,
        "version_label": run.version_label or run.uid,
        "capture_session_id": run.capture_session_id,
        "import_uid": run.import_uid,
        "lineage_status": "linked" if (run.capture_session_id or run.import_uid) else "legacy",
        "parent_run_uid": run.parent_run_uid,
        "capture": (snapshot.get("capture") or {}),
        "config_hash": run.config_hash,
        "artifact_sha256": run.artifact_sha256,
        "model_sha256": run.model_sha256,
        "gate_status": run.gate_status,
        "gate": run.gate_json or {},
        "promotion_stage": run.promotion_stage,
        "is_baseline": bool(run.is_baseline),
        "promoted_by": run.promoted_by,
        "promoted_at": run.promoted_at,
        "model_id": run.model_id,
        "engine": run.engine,
        "task_type": run.task_type,
        "status": run.status,
        "source_method": run.source_method,
        "created_at": run.created_at,
        "finished_at": run.finished_at,
        "duration_sec": run.duration_sec,
        "gaussians": run.gaussians,
        "snapshot": snapshot,
        "memory": run.memory,
        "defects": run.defects,
        "correction": run.correction,
        "next_step": run.next_step,
        "verdict": run.verdict,
        "evidence_uri": run.evidence_uri,
        "version": run.version,
        "created_by": run.created_by,
        "updated_by": run.updated_by,
        "recorded_at": run.recorded_at,
        "updated_at": run.updated_at,
    }
