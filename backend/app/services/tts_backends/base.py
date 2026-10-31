"""
TTS 后端抽象（P2：可换合成引擎的单一接口）
================================================================

设计约束（来自 P1 实锤，见 展厅图文自动语音导览设计方案-v1.0 §260 / §458）：
- **接口不变、换实现**：P2 把合成引擎从 edge-tts 换成自部署的 CosyVoice2 等，
  只替换后端实现，外层 `ensure_audio` / `ensure_audio_async` / `attach_audio` 不动。
- **产物同构**：仍是「音频文件 + 相对 URL」，前端 `<audio>` 播放逻辑零改动。
- **合成失败 ≠ 发布失败**：`synth` 任何异常都返回 None，绝不抛出到发布主流程。
- **落盘集中管控**：`synth` 只负责**产出音频字节**；磁盘写入统一由 `audio_guide._persist`
  完成（唯一 tmp + `os.replace` 原子改名）。两个后端自然共享同一道**跨平台并发防护**
  （P1 实锤：固定 tmp 名在 Windows 撞 WinError 32、在 Linux 无锁截断交错 ⇒ 杂音），
  无需各自重写原子写。

@date 2026-10-18
"""
from __future__ import annotations

import logging
from abc import ABC, abstractmethod
from typing import Optional

logger = logging.getLogger(__name__)


class TTSBackend(ABC):
    """合成后端基类。子类只需实现 `synth` 并返回音频字节（或 None）。"""

    # —— 子类覆盖 ——
    name: str = "base"
    # 产物扩展名：edge-tts 出 mp3；本地模型（CosyVoice2 等）原生出 wav，零额外依赖，
    # 浏览器 <audio> 原生支持 wav，故沿用 wav，不必引入 ffmpeg 转码。
    suffix: str = "mp3"

    @abstractmethod
    async def synth(self, cleaned: str, voice: str, rate: str, key: str) -> Optional[bytes]:
        """合成 `cleaned` 文本，返回音频字节；不可用 / 失败返回 None。

        `voice` / `rate` 对部分本地模型可能无意义（走模型自带 speaker），可忽略。
        `key` 仅用于日志追踪。
        """
        raise NotImplementedError
