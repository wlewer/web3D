"""官方 12fps 交付帧数：把非标准帧数（如 15 帧/1s）等间隔重采样到 13/25/49/97。

只做降采样，不复制帧：源帧数不足时返回 None，由调用方明确报错，避免用重复帧凑数。
"""
from __future__ import annotations

from typing import Optional

OFFICIAL_FPS = 12
# 时长秒 → 交付帧数（含首尾端点）
OFFICIAL_COUNTS = ((1.0, 13), (2.0, 25), (4.0, 49), (8.0, 97))


def official_target_count(duration_sec: Optional[float], tolerance: float = 0.6) -> Optional[int]:
    if duration_sec is None:
        return None
    for sec, count in OFFICIAL_COUNTS:
        if abs(duration_sec - sec) <= tolerance:
            return count
    return None


def resample_indices(n: int, target: int) -> Optional[list[int]]:
    """等间隔取 target 个唯一索引（含首尾）；n<target 或参数非法返回 None。"""
    if n <= 0 or target <= 0 or n < target:
        return None
    if n == target:
        return list(range(n))
    if target == 1:
        return [0]
    return [round(i * (n - 1) / (target - 1)) for i in range(target)]
