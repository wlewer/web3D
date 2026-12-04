"""录制→训练 provenance 契约（纯函数，可单测）。"""
from __future__ import annotations

from typing import Any

CAPTURE_KEYS = ("cams", "fps", "moments", "duration_sec", "resolution", "has_alpha_mask")


def zip_capture_provenance(
    meta: dict[str, Any],
    motion: dict[str, Any],
    width: int,
    height: int,
    moment_count: int,
) -> dict[str, Any]:
    """从 4D ZIP metadata 提取真实存在的字段；缺失留 None，不猜。"""
    fps = meta.get("timeline_fps") or meta.get("fps") or 0
    duration = meta.get("duration_sec") or motion.get("clip_duration_sec") or 0
    if not duration:
        start = float(motion.get("clip_start_sec") or 0)
        end = float(motion.get("clip_end_sec") or 0)
        duration = end - start if end > start else 0
    alpha = bool(
        meta.get("has_alpha_mask")
        or (meta.get("capture") or {}).get("has_alpha_mask")
        or (meta.get("camera") or {}).get("has_alpha_mask")
    )
    return {
        "cams": int((meta.get("rig") or {}).get("camera_count") or 0) or meta.get("cams"),
        "fps": float(fps) if fps else None,
        "moments": int(moment_count) if moment_count else None,
        "duration_sec": round(float(duration), 6) if duration else None,
        "resolution": f"{int(width)}x{int(height)}" if width and height else None,
        "has_alpha_mask": alpha,
        "clip_start_sec": motion.get("clip_start_sec"),
        "clip_end_sec": motion.get("clip_end_sec"),
        "temporal_sequence": True,
    }


def import_meta_provenance(import_meta: dict[str, Any]) -> tuple[dict[str, Any], bool, bool]:
    """从 import-frames 的 meta.json 生成训练 meta provenance。

    返回 (cleaned_provenance, provenance_complete, temporal_sequence)。
    静态单时刻导入没有 fps/moments，complete=false、temporal=false 是真实状态。
    """
    cm = import_meta.get("meta") or {}
    prov = {
        "source": cm.get("source") or import_meta.get("source"),
        "cams": cm.get("cams"),
        "fps": cm.get("fps") or cm.get("timeline_fps"),
        "moments": cm.get("moments"),
        "duration_sec": cm.get("duration_sec"),
        "resolution": cm.get("resolution"),
        "has_alpha_mask": cm.get("has_alpha_mask"),
        "segment_index": cm.get("segment_index"),
        "segment_count": cm.get("segment_count"),
        "moment": cm.get("moment"),
        "clip": cm.get("clip"),
    }
    cleaned = {k: v for k, v in prov.items() if v not in (None, "")}
    complete = all(prov.get(k) not in (None, "") for k in CAPTURE_KEYS)
    temporal = bool(prov.get("fps") and int(prov.get("moments") or 0) > 1)
    return cleaned, complete, temporal
