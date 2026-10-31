"""
edge-tts 后端（P1 主力，云端免费神经语音）
================================================================
把原 `audio_guide._synth` 里的 edge-tts 逻辑搬到这里，行为完全一致：
- 延迟导入 edge_tts（只在真正合成时引入依赖）；
- 流式收集字节；缺失依赖 / 出网失败 ⇒ 返回 None（静默降级）。
"""
from __future__ import annotations

import logging
from typing import Optional

from .base import TTSBackend

logger = logging.getLogger(__name__)


class EdgeTtsBackend(TTSBackend):
    name = "edge-tts"
    suffix = "mp3"

    async def synth(self, cleaned: str, voice: str, rate: str, key: str) -> Optional[bytes]:
        try:
            import edge_tts
        except Exception as exc:  # noqa: BLE001
            logger.warning("[audio-guide] edge-tts 不可用，跳过合成: %s", exc)
            return None
        try:
            chunks: list[bytes] = []
            communicate = edge_tts.Communicate(cleaned, voice, rate=rate)
            async for chunk in communicate.stream():
                if chunk.get("type") == "audio":
                    chunks.append(chunk["data"])
            data = b"".join(chunks)
            return data if data else None
        except Exception as exc:  # noqa: BLE001
            logger.warning("[audio-guide] edge-tts 合成失败（不影响发布）: %s", exc)
            return None
