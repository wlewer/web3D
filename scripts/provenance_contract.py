"""录制→训练 provenance 契约（纯函数，可单测）。"""
from __future__ import annotations

from typing import Any

CAPTURE_KEYS = ("cams", "fps", "moments", "duration_sec", "resolution", "has_alpha_mask")


def has_alpha_mask(meta: dict[str, Any]) -> bool:
    """Recorders have placed this flag at top level, under capture, or camera."""
    return bool(
        meta.get("has_alpha_mask")
        or (meta.get("capture") or {}).get("has_alpha_mask")
        or (meta.get("camera") or {}).get("has_alpha_mask")
    )


def zip_capture_provenance(
    meta: dict[str, Any],
    motion: dict[str, Any],
    width: int,
    height: int,
    moment_count: int,
) -> dict[str, Any]:
    """从 4D ZIP metadata 提取真实存在的字段；缺失留 None，不猜。

    duration_sec 必须描述这个包实际覆盖的时长（clip_end - clip_start），
    否则 2s 录制窗口会被整段 clip 时长（如 34.88s）覆盖，和 moments/fps 对不上。
    """
    fps = meta.get("timeline_fps") or meta.get("fps") or 0
    start = motion.get("clip_start_sec")
    end = motion.get("clip_end_sec")
    window = 0.0
    if start is not None and end is not None and float(end) > float(start):
        window = float(end) - float(start)
    source_clip = float(motion.get("clip_duration_sec") or meta.get("duration_sec") or 0)
    duration = window or source_clip
    alpha = has_alpha_mask(meta)
    return {
        "cams": int((meta.get("rig") or {}).get("camera_count") or 0) or meta.get("cams"),
        "fps": float(fps) if fps else None,
        "moments": int(moment_count) if moment_count else None,
        "duration_sec": round(float(duration), 6) if duration else None,
        "source_clip_duration_sec": round(source_clip, 6) if source_clip else None,
        "resolution": f"{int(width)}x{int(height)}" if width and height else None,
        "has_alpha_mask": alpha,
        "clip_start_sec": start,
        "clip_end_sec": end,
        "temporal_sequence": int(moment_count or 0) > 1,
    }


def duration_matches_moments(
    fps: Any, moments: Any, duration_sec: Any, tolerance_frames: float = 1.5
) -> bool:
    """录制窗口、fps、时刻数必须互相自洽：moments ≈ duration * fps + 1。"""
    try:
        fps_f = float(fps)
        moments_i = int(moments)
        duration_f = float(duration_sec)
    except (TypeError, ValueError):
        return False
    if fps_f <= 0 or moments_i <= 0 or duration_f <= 0:
        return False
    return abs(duration_f * fps_f + 1 - moments_i) <= tolerance_frames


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
        "clip_start_sec": cm.get("clip_start_sec"),
        "clip_end_sec": cm.get("clip_end_sec"),
        "source_clip_duration_sec": cm.get("source_clip_duration_sec"),
        "segment_index": cm.get("segment_index"),
        "segment_count": cm.get("segment_count"),
        "moment": cm.get("moment"),
        "clip": cm.get("clip"),
    }
    cleaned = {k: v for k, v in prov.items() if v not in (None, "")}
    complete = all(prov.get(k) not in (None, "") for k in CAPTURE_KEYS)
    temporal = bool(prov.get("fps") and int(prov.get("moments") or 0) > 1)
    return cleaned, complete, temporal
