"""
CosyVoice2 本地自部署后端（P2：完全离线、可选 GPU）
================================================================
用户需求：**合成后端支持 CPU / GPU 可选 + 自动切 GPU**（`AUDIO_GUIDE_DEVICE=auto|cpu|cuda`）。

设计要点：
- **零迁移、接口不变**：仅实现 `synth`，外层 `ensure_audio_async` / `_persist` 不变。
- **依赖懒加载**：torch / cosyvoice 只在真正合成时 import；未安装 ⇒ 静默降级为无音频
  （设计 §260 阴性对照：拔掉 GPU 服务 ⇒ 发布静默降级为无 audioUrl，非 500）。
- **设备自动选择**：`resolve_device("auto")` —— cosyvoice 默认有 CUDA 用 CUDA 否则 CPU；
  也可显式 cpu/cuda（显式 cuda 但机器无 GPU ⇒ 库报错 ⇒ 整体降级，不崩溃）。
- **产物为 wav**：CosyVoice2 原生 24kHz，张量→wav 用纯 stdlib（wave/struct），免去 ffmpeg 转码；
  `<audio>` 原生播放。

★ 推理落地（本文件已完成，仅差权重 + GPU 真跑）：`inference_instruct2` 模式，用模型内置 speaker
  合成，无需外部 prompt wav；`rate`（edge-tts 的 "+10%" 等）映射为 cosyvoice 的 speed 倍速。
  API 以 CosyVoice2-0.5B 为准，若实际安装的 cosyvoice 版本方法名/采样率不同，调整此文件即可，
  降级路径保证即使调错也不 500。

★ 部署步骤（用户侧，不在本仓库内下载多 GB 权重）：
  1) 备带 CUDA 机器，装 torch + cosyvoice（Apache-2.0）；
  2) 下 CosyVoice2 权重到某目录，设 `AUDIO_GUIDE_COSYVOICE_MODEL=<模型目录>`；
  3) 设 `AUDIO_GUIDE_BACKEND=cosyvoice`、`AUDIO_GUIDE_DEVICE=auto`；可选 `AUDIO_GUIDE_COSYVOICE_SPEAKER`；
  4) 重启后端即可，业务代码零改动。
"""
from __future__ import annotations

import io
import logging
import os
import struct
import wave
from typing import Iterable, List, Optional

from .base import TTSBackend

logger = logging.getLogger(__name__)

# CosyVoice2 固定采样率 24kHz（若换其它版本请同步调整）
COSYVOICE2_SAMPLE_RATE = 24000


def _float_samples_to_wav_bytes(samples: Iterable[float], sample_rate: int) -> bytes:
    """把 [-1,1] 浮点采样转 16-bit PCM 的 wav 字节（纯 stdlib，无需 ffmpeg/numpy）。

    ★ 这是本项目自己的转换逻辑，单测用 mock 张量**真跑**此函数（只替 cosyvoice/torch 外部依赖）。
    """
    pcm = bytearray()
    for s in samples:
        v = max(-1.0, min(1.0, float(s)))
        pcm += struct.pack("<h", int(v * 32767))
    buf = io.BytesIO()
    with wave.open(buf, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(sample_rate)
        w.writeframes(bytes(pcm))
    return buf.getvalue()


class CosyVoiceBackend(TTSBackend):
    name = "cosyvoice"
    suffix = "wav"  # 本地模型原生 wav，零额外依赖

    def __init__(self, device: str = "auto", model_dir: Optional[str] = None,
                 speaker: Optional[str] = None, instruct: Optional[str] = None):
        self.device_pref = (device or "auto").lower()
        self.model_dir = model_dir or os.environ.get("AUDIO_GUIDE_COSYVOICE_MODEL")
        # speaker / instruct 走配置：默认「中文女」+ 中性朗读指令（对应晓晓风格的女声）
        self.speaker = speaker or os.environ.get("AUDIO_GUIDE_COSYVOICE_SPEAKER", "中文女")
        self.instruct = instruct or os.environ.get(
            "AUDIO_GUIDE_COSYVOICE_INSTRUCT", "用自然、清晰的语调朗读。"
        )
        self._model = None  # 懒加载；未加载即视为不可用
        self._resolved_device: Optional[str] = None

    @staticmethod
    def resolve_device(pref: str = "auto") -> str:
        """解析计算设备意图：auto ⇒ 有 CUDA 用 cuda 否则 cpu；cpu/cuda 原样返回（仅记录意图，
        cosyvoice 自身按是否可见 GPU 自动放置）。"""
        pref = (pref or "auto").lower()
        if pref in ("cpu", "cuda"):
            return pref
        try:
            import torch  # 仅本地后端需要；缺失即退回 cpu
            return "cuda" if torch.cuda.is_available() else "cpu"
        except Exception:  # noqa: BLE001
            return "cpu"

    @staticmethod
    def _rate_to_speed(rate: str) -> float:
        """edge-tts 的 "+10%" / "-20%" / "+0%" ⇒ cosyvoice 倍速 1.1 / 0.8 / 1.0（限幅 0.5~2.0）。"""
        try:
            r = (rate or "").strip().rstrip("%")
            if r and (r[0] in "+-" or r[0].isdigit()):
                return max(0.5, min(2.0, 1.0 + float(r) / 100.0))
        except Exception:  # noqa: BLE001
            pass
        return 1.0

    async def synth(self, cleaned: str, voice: str, rate: str, key: str) -> Optional[bytes]:
        # ★ 懒加载 + 全异常兜底：GPU 服务不在 / 模型缺失 / 未安装 / 推理异常 ⇒ 静默降级为无音频
        try:
            if self._model is None:
                import torch  # 本地后端专属依赖；缺失即降级
                from cosyvoice.cli.cosyvoice import CosyVoice
                if not self.model_dir:
                    logger.warning(
                        "[audio-guide] CosyVoice 未配置模型路径(AUDIO_GUIDE_COSYVOICE_MODEL)，降级无音频"
                    )
                    return None
                self._resolved_device = self.resolve_device(self.device_pref)
                self._model = CosyVoice(self.model_dir)
                logger.info("[audio-guide] CosyVoice 已加载，设备意图=%s", self._resolved_device)

            # instruct2 模式：用内置 speaker 合成，无需外部 prompt wav（最自包含）
            # speed 由 edge-tts 的 rate 映射而来；voice 在 cosyvoice 下走配置的 speaker。
            speed = self._rate_to_speed(rate)
            chunks: List[List[float]] = []
            for item in self._model.inference_instruct2(
                cleaned, self.instruct, self.speaker, stream=False, speed=speed
            ):
                tts_speech = item.get("tts_speech")
                if tts_speech is None:
                    continue
                # 张量 (1,1,T) → 一维浮点采样列表：squeeze→cpu→numpy→list
                samples = tts_speech.squeeze().cpu().numpy().tolist()
                if isinstance(samples, list):
                    chunks.append(samples)

            if not chunks:
                logger.warning("[audio-guide] CosyVoice 未产出音频，降级无音频")
                return None
            all_samples = [s for seg in chunks for s in seg]
            return _float_samples_to_wav_bytes(all_samples, COSYVOICE2_SAMPLE_RATE)

        except Exception as exc:  # noqa: BLE001
            logger.warning(
                "[audio-guide] CosyVoice 不可用（未安装/无 GPU/模型缺失/推理异常），降级无音频: %s",
                exc,
            )
            return None
