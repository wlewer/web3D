"""
媒体 faststart 预编码（2026-10-01 修复「视频屏拖进度条卡 10+ 秒 / 播放中偶发卡顿」）
============================================================================
根因（实测 1671c7….mp4）：用户直传的 MP4（手机直录/网源）moov box 通常在**文件尾**
（mdat 占满文件、moov 收尾）——非 faststart。浏览器 <video> seek 到远端位置时必须
跨整个文件反复探测/回拉数据，表现为「拖完进度条 10 多秒才继续播」；播放中的周期性
缓冲停顿也常与 moov 远端、索引缺失导致的预读低效相关。

方案：上传落盘后跑 `ffmpeg -c copy -movflags +faststart` **流拷贝重封装**（零转码，
77MB ≈ 1~2s），把 moov 挪到文件头。ffmpeg 取自 imageio_ffmpeg wheel 自带二进制
（系统未必装了 ffmpeg）；不可用/失败时保留原文件——只是 seek 慢，不破坏可用性。
"""
from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path

from loguru import logger

# 浏览器 <video> 通用免硬解依赖的编码（缺省即全平台软/硬解全覆盖）
WEB_SAFE_CODECS = {"h264", "vp8", "vp9", "av1"}


def _ffmpeg_exe() -> str | None:
    """取 wheel 内置 ffmpeg；环境没有 imageio_ffmpeg 时返回 None（跳过，不报错）。"""
    try:
        import imageio_ffmpeg
        return imageio_ffmpeg.get_ffmpeg_exe()
    except Exception:
        return None


def probe_video_codec(path: str | Path) -> str | None:
    """探测视频流编码名（h264/hevc/vp9…）；探测失败返回 None。"""
    exe = _ffmpeg_exe()
    if not exe:
        return None
    try:
        r = subprocess.run(
            [exe, "-i", str(path)], capture_output=True, timeout=60,
        )
        m = re.search(r"Video:\s*([a-z0-9]+)", (r.stderr or b"").decode("utf-8", "replace"))
        return m.group(1) if m else None
    except Exception:
        return None


def ensure_web_codec(path: str | Path, timeout_s: int = 600) -> bool:
    """上传预处理总入口（2026-10-01「视频屏切换老卡」治本）：

    ① 非 web-safe 编码（实测用户片源全是 **HEVC/H.265**——Chrome 仅硬解、每次
       起播/切点都要重新初始化解码器 =「切换卡顿」；无 HEVC 硬解的机器直接黑屏）
       → **转码 H.264**（libx264 veryfast + AAC，通用软/硬解全覆盖）；
    ② web-safe 编码 → 仅 faststart 重封装（moov 前置，修 seek 卡）。

    两者都走临时文件 + 原子替换，失败保留原片绝不抛出。
    """
    src = Path(path)
    if src.suffix.lower() == ".webm":
        return _repack(src, extra=[], what="faststart(webm 原生流式)")   # webm 无 moov，无需处理
    if src.suffix.lower() != ".mp4" or not src.is_file():
        return False
    codec = probe_video_codec(src)
    if codec is None:
        logger.warning("[faststart] 编码探测失败，仅做 faststart 重封装")
        return _repack(src, extra=["-movflags", "+faststart"], what="faststart")
    if codec in WEB_SAFE_CODECS:
        return _repack(src, extra=["-movflags", "+faststart"], what=f"faststart({codec})")
    # 非 web-safe（hevc/mjpeg…）→ 转码 H.264（画质 crf22 视觉无损级，veryfast 兼顾耗时）
    logger.info(f"[faststart] 检测到非通用编码 {codec} → 转码 H.264（浏览器通用解码）")
    tmp = src.with_suffix(".web.mp4")
    exe = _ffmpeg_exe()
    if not exe:
        return False
    try:
        r = subprocess.run(
            [exe, "-y", "-loglevel", "error", "-i", str(src),
             "-c:v", "libx264", "-preset", "veryfast", "-crf", "22", "-pix_fmt", "yuv420p",
             "-c:a", "aac", "-b:a", "128k",
             "-movflags", "+faststart", str(tmp)],
            capture_output=True, timeout=timeout_s,
        )
        if r.returncode != 0 or not tmp.is_file() or tmp.stat().st_size < 1024:
            err = (r.stderr or b"")[:300].decode("utf-8", "replace")
            logger.warning(f"[faststart] 转码失败 rc={r.returncode} 保留原片: {err}")
            tmp.unlink(missing_ok=True)
            return False
        os.replace(tmp, src)
        logger.info(f"[faststart] 已转码 H.264: {src.name} ({src.stat().st_size // 1048576}MB)")
        return True
    except subprocess.TimeoutExpired:
        logger.warning(f"[faststart] 转码超时(>{timeout_s}s)，保留原片")
        tmp.unlink(missing_ok=True)
        return False
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[faststart] 转码异常: {e}")
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass
        return False


def _repack(src: Path, extra: list[str], what: str, timeout_s: int = 180) -> bool:
    """`-c copy` 流拷贝重封装（零转码），仅重排容器结构。失败只记日志。"""
    exe = _ffmpeg_exe()
    if not exe:
        logger.warning("[faststart] imageio_ffmpeg 不可用，跳过重封装（seek 可能偏慢）")
        return False
    tmp = src.with_suffix(".faststart.mp4")
    try:
        r = subprocess.run(
            [exe, "-y", "-loglevel", "error", "-i", str(src), "-c", "copy", *extra, str(tmp)],
            capture_output=True, timeout=timeout_s,
        )
        if r.returncode != 0 or not tmp.is_file() or tmp.stat().st_size < 1024:
            err = (r.stderr or b"")[:300].decode("utf-8", "replace")
            logger.warning(f"[faststart] 重封装失败 rc={r.returncode} 保留原片: {err}")
            tmp.unlink(missing_ok=True)
            return False
        os.replace(tmp, src)
        logger.info(f"[faststart] {what}完成: {src.name} ({src.stat().st_size // 1048576}MB)")
        return True
    except subprocess.TimeoutExpired:
        logger.warning(f"[faststart] 重封装超时(>{timeout_s}s)，保留原片")
        tmp.unlink(missing_ok=True)
        return False
    except Exception as e:  # noqa: BLE001 —— 兜底：预处理永不阻断上传
        logger.warning(f"[faststart] 重封装异常: {e}")
        try:
            tmp.unlink(missing_ok=True)
        except Exception:
            pass
        return False


def ensure_faststart(path: str | Path, timeout_s: int = 180) -> bool:
    """（兼容旧名）就地 faststart 重封装。新代码请用 ensure_web_codec。"""
    return _repack(Path(path), extra=["-movflags", "+faststart"], what="faststart", timeout_s=timeout_s)
