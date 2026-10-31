"""
TTS 后端注册与选择（P2 入口）
================================================================
- `get_active_backend()`：按 `AUDIO_GUIDE_BACKEND`（默认 edge-tts）与 `AUDIO_GUIDE_DEVICE`
  （默认 auto）返回后端实例，按 (name, device) 缓存。
- 未知后端名 ⇒ 回退 edge-tts（避免配置错误导致发布链路整体不可用）。
- `reset_backend_cache()`：测试或运行时切换配置后清缓存。
"""
from __future__ import annotations

import logging
import os
from typing import Dict, Optional, Tuple

from .base import TTSBackend
from .cosyvoice_backend import CosyVoiceBackend
from .edge_tts_backend import EdgeTtsBackend

logger = logging.getLogger(__name__)

_BACKENDS: Dict[str, type] = {
    "edge-tts": EdgeTtsBackend,
    "cosyvoice": CosyVoiceBackend,
}

# 按 (name, device) 缓存实例；切换配置后需 reset_backend_cache()
_BACKEND_CACHE: Dict[Tuple[str, str], TTSBackend] = {}


def get_active_backend(name: Optional[str] = None) -> TTSBackend:
    name = (name or os.environ.get("AUDIO_GUIDE_BACKEND", "edge-tts")).strip().lower()
    device = os.environ.get("AUDIO_GUIDE_DEVICE", "auto").strip().lower()
    if name not in _BACKENDS:
        logger.warning("[audio-guide] 未知 TTS 后端 %r，回退 edge-tts", name)
        name = "edge-tts"
    cache_key = (name, device)
    inst = _BACKEND_CACHE.get(cache_key)
    if inst is None:
        cls = _BACKENDS[name]
        inst = cls(device=device) if name == "cosyvoice" else cls()
        _BACKEND_CACHE[cache_key] = inst
    return inst


def reset_backend_cache() -> None:
    """清空后端实例缓存（测试 / 运行时改配置后调用）。"""
    _BACKEND_CACHE.clear()
