"""
媒体处理 API 路由 - 视频抽帧（轮询模式）
Media processing API - Video frame extraction (polling mode)

独立工具接口：用户上传视频 → 后端 OpenCV 抽帧 → 输出 JPG/PNG/WebP 图片序列 → 预览/下载。

架构：POST 提交任务 → 立即返回 task_id → 前端 GET 轮询进度/结果。
比 SSE 更稳定，不受代理/防火墙/CORS 影响。
"""
import asyncio
import os
import re
import shutil
import time
import logging
from pathlib import Path
from typing import Optional, Dict, Any
from concurrent.futures import ThreadPoolExecutor, Future

from fastapi import APIRouter, UploadFile, File, Form, HTTPException, BackgroundTasks
from fastapi.responses import StreamingResponse, FileResponse, JSONResponse

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/media", tags=["媒体处理"])

# 帧存储根目录（使用绝对路径，避免工作目录变化导致找不到文件）
FRAMES_ROOT = Path(__file__).resolve().parent.parent.parent.parent / "uploads" / "media" / "frames"
FRAMES_ROOT.mkdir(parents=True, exist_ok=True)

VIDEO_EXTS = (
    '.mp4', '.mov', '.avi', '.mkv', '.webm', '.m4v', '.flv',
    '.wmv', '.3gp', '.ts', '.mts', '.m2ts', '.vob', '.ogv',
    '.dv', '.gif', '.rm', '.rmvb', '.asf', '.f4v',
)
# OpenCV VideoCapture 实际支持的格式远超此列表
# 此列表仅用于前端文件选择器的 accept 提示和快速校验
# 后端实际解码能力取决于系统安装的 ffmpeg/opencv 编译选项

# 内存中的任务状态存储（生产环境应换 Redis）
_tasks: Dict[str, Dict[str, Any]] = {}

# 全局线程池（复用，避免每次创建新线程池开销）
_executor = ThreadPoolExecutor(max_workers=4, thread_name_prefix="frame-extract")


# ─── OpenCV 延迟导入 ───

def _cv2():
    try:
        import cv2
        return cv2
    except ImportError:
        logger.error("[抽帧] opencv-python 未安装")
        return None


def _cv(name):
    c = _cv2()
    if c is None:
        raise RuntimeError("opencv-python 未安装，无法抽帧")
    return getattr(c, name)


# ─── 工具函数 ───

def _parse_time(t: str) -> float:
    if not t:
        return 0.0
    t = t.strip()
    m = re.match(r'^(\d+):(\d{1,2})(?:[.:](\d{1,3}))?$', t)
    if m:
        mm = int(m.group(1))
        ss = int(m.group(2))
        frac = int((m.group(3) or '0').ljust(3, '0')) / 1000.0
        return float(mm * 60 + ss) + frac
    try:
        return float(t)
    except ValueError:
        return 0.0


def _save_frame(frame, out_path: Path, fmt: str) -> bool:
    cv2 = _cv2()
    try:
        if fmt == 'jpg':
            cv2.imwrite(str(out_path), frame, [int(_cv('IMWRITE_JPEG_QUALITY')), 92])
        elif fmt == 'png':
            cv2.imwrite(str(out_path), frame, [int(_cv('IMWRITE_PNG_COMPRESSION')), 6])
        elif fmt == 'webp':
            cv2.imwrite(str(out_path), frame, [int(_cv('IMWRITE_WEBP_QUALITY')), 88])
        else:
            cv2.imwrite(str(out_path), frame)
        return out_path.exists() and out_path.stat().st_size > 0
    except Exception as e:
        logger.warning(f"[抽帧] 保存帧失败 {out_path.name}: {e}")
        return False


def _update_progress(task_id: str, phase: str, percent: int, current: int = 0, total: int = 0):
    """更新内存中任务进度（含帧数）。"""
    if task_id in _tasks:
        _tasks[task_id]['phase'] = phase
        _tasks[task_id]['percent'] = percent
        _tasks[task_id]['current_frame'] = current
        _tasks[task_id]['total_frames'] = total
        # 日志：方便调试进度不走动问题
        logger.debug(f"[进度] task={task_id[:8]}... phase={phase} pct={percent} frame={current}/{total}")


# ─── 核心抽帧逻辑（同步） ───

def _extract_core(
    task_id: str,
    video_path: Path,
    out_dir: Path,
    *,
    fmt: str,
    frame_rate: float,
    time_start: float,
    time_end: float,
    max_frames: int,
    name_prefix: str = "img",
    name_suffix_mode: str = "_00001",
):
    """核心抽帧（同步，在线程池执行）。直接写 _tasks 状态供轮询读取。"""
    cv2 = _cv2()

    # 标记开始
    _update_progress(task_id, 'extract', 0, 0, 0)

    cap = cv2.VideoCapture(str(video_path))
    if not cap.isOpened():
        _tasks[task_id]['status'] = 'error'
        _tasks[task_id]['error'] = f"无法打开视频：{video_path.name}"
        return

    # ── 第一步：获取视频元信息 ──
    video_fps = cap.get(int(_cv('CAP_PROP_FPS'))) or 25.0
    video_fps = max(1.0, video_fps)  # 防止 0 或负数
    total_video_frames = int(cap.get(int(_cv('CAP_PROP_FRAME_COUNT'))) or 0)
    video_duration = (total_video_frames / video_fps) if total_video_frames > 0 else 0.0

    logger.info(f"[抽帧] 视频: {video_path.name}, fps={video_fps:.2f}, 总帧={total_video_frames}, 时长={video_duration:.2f}s")

    # ── 第二步：计算时间范围和采样参数 ──
    start_sec = max(0.0, time_start)
    end_sec = min(time_end if (time_end and time_end > start_sec) else (video_duration or 3600), video_duration or 3600)

    # 目标抽帧率（每秒抽多少帧）
    target_fps = max(0.1, frame_rate) if frame_rate and frame_rate > 0 else 5.0

    # 计算采样间隔（每隔多少秒抽一帧）
    sample_interval_sec = 1.0 / target_fps  # 例如 5fps → 每 0.2 秒一帧
    total_estimate = min(max_frames, int((end_sec - start_sec) * target_fps))
    if total_estimate <= 0:
        total_estimate = 1

    logger.info(f"[抽帧] 时间范围: {start_sec:.2f}s ~ {end_sec:.2f}s, 目标fps={target_fps:.2f}, 预估帧数={total_estimate}")

    # ⭐ 关键修复：在开始抽帧前就设置 total_frames，这样前端能立即显示总帧数
    _update_progress(task_id, 'extract', 1, 0, total_estimate)

    ext = '.jpg' if fmt == 'jpg' else ('.png' if fmt == 'png' else '.webp')
    saved: list[Path] = []

    # ── 命名格式化函数 ──
    def _make_filename(idx: int, t_sec: float) -> str:
        """根据命名规范生成文件名。"""
        seq = idx + 1  # 1-based
        if name_suffix_mode == '_00001':
            suffix = f"_{seq:05d}"
        elif name_suffix_mode == '_00007':
            suffix = f"_{seq:07d}"
        elif name_suffix_mode == '_at_1m02s':
            total_sec = int(t_sec)
            m, s = divmod(total_sec, 60)
            suffix = f"_at_{m}m{s:02d}s"
        else:
            suffix = f"_{seq:05d}"
        return f"{name_prefix}{suffix}{ext}"

    # ── 第三步：按时间戳逐帧采样（最可靠的方式） ──
    current_time = start_sec
    saved_count = 0

    while current_time <= end_sec and saved_count < max_frames:
        # 方式：直接用 CAP_PROP_POS_MSEC 定位到毫秒时间戳（比按帧号定位更可靠）
        msec = int(current_time * 1000)
        cap.set(int(_cv('CAP_PROP_POS_MSEC')), msec)
        ok, frame = cap.read()

        if not ok:
            # 读不到帧了，可能到了视频末尾
            logger.info(f"[抽帧] 在 t={current_time:.2f}s 处无法读取帧，停止")
            break

        # 保存当前帧（使用命名规范）
        out_path = out_dir / _make_filename(saved_count, current_time)
        if _save_frame(frame, out_path, fmt):
            saved.append(out_path)
            saved_count += 1

            # 每帧都更新进度（190帧的更新开销可忽略不计）
            pct = int((saved_count / max(1, total_estimate)) * 100)
            _update_progress(task_id, 'extract', min(pct, 99), saved_count, total_estimate)

        # 推进到下一个采样时间点
        current_time += sample_interval_sec

    cap.release()
    logger.info(f"[抽帧] 完成，共保存 {len(saved)} 帧")

    # 清晰度分析
    best_idx = -1
    total_saved = len(saved)
    if saved:
        _update_progress(task_id, 'analyze', 5, 0, total_saved)
        best_idx = _analyze_sharpness(saved, task_id=task_id)
        _update_progress(task_id, 'analyze', 100, total_saved, total_saved)

    # 写入最终结果到 _tasks
    _tasks[task_id]['status'] = 'done'
    _tasks[task_id]['phase'] = 'done'
    _tasks[task_id]['percent'] = 100
    _tasks[task_id]['current_frame'] = total_saved
    _tasks[task_id]['total_frames'] = total_saved
    _tasks[task_id]['count'] = len(saved)
    _tasks[task_id]['frames'] = [
        {
            "name": p.name,
            "url": f"/api/v1/media/frames/{task_id}/{p.name}",
            "sharpest": (i == best_idx),
        }
        for i, p in enumerate(saved)
    ]
    _tasks[task_id]['zip_url'] = f"/api/v1/media/frames/{task_id}/archive.zip"


def _analyze_sharpness(frames: list[Path], task_id: str | None = None) -> int:
    """分析所有帧的清晰度，返回最清晰帧的索引。"""
    cv2 = _cv2()
    try:
        import numpy as np
    except ImportError:
        logger.warning("[抽帧] numpy 未安装，跳过清晰度分析")
        return -1

    total = len(frames)
    best_idx, best_score = -1, -1.0
    for i, p in enumerate(frames):
        try:
            img = cv2.imread(str(p), int(_cv('IMREAD_GRAYSCALE')))
            if img is None:
                continue
            score = cv2.Laplacian(img, int(_cv('CV_64F'))).var()
            if score > best_score:
                best_score, best_idx = score, i

            # 每分析 10% 更新一次进度
            if task_id and total > 0 and (i + 1) % max(1, total // 10) == 0:
                pct = 5 + int(((i + 1) / total) * 90)  # 5% ~ 95%
                _update_progress(task_id, 'analyze', min(pct, 95), i + 1, total)

        except Exception:
            continue
    return best_idx


# ─── API 端点 ───

@router.post("/extract-frames")
async def extract_frames(
    background_tasks: BackgroundTasks,
    files: UploadFile = File(None),
    url: str = Form(""),
    output_format: str = Form("jpg"),
    frame_rate: float = Form(5),
    time_start: str = Form("00:00.00"),
    time_end: str = Form(""),
    max_frames: int = Form(40),
    name_prefix: str = Form("img"),
    name_suffix_mode: str = Form("_00001"),
):
    """
    提交抽帧任务（异步）。
    返回 task_id，前端用 GET /api/v1/media/tasks/{task_id} 轮询进度和结果。
    """
    # OpenCV 预检
    if _cv2() is None:
        raise HTTPException(status_code=500, detail="后端未安装 opencv-python")

    fmt = (output_format or "jpg").lower()
    if fmt not in ("jpg", "png", "webp"):
        fmt = "jpg"
    ts = _parse_time(time_start)
    te = _parse_time(time_end)

    task_id = f"{int(time.time()*1000)}-{os.getpid()}"
    out_dir = FRAMES_ROOT / task_id

    try:
        out_dir.mkdir(parents=True, exist_ok=True)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"创建临时目录失败：{e}")

    # 准备输入视频
    video_path = None
    if files is not None and files.filename:
        suffix = Path(files.filename).suffix.lower()
        if suffix not in VIDEO_EXTS:
            raise HTTPException(status_code=400, detail=f"不支持的视频格式：{suffix}")
        video_path = out_dir / f"input{suffix}"
        content = await files.read()
        with open(video_path, 'wb') as f:
            f.write(content)
    elif url and url.strip():
        try:
            import httpx
            async with httpx.AsyncClient(timeout=120, follow_redirects=True) as client:
                resp = await client.get(url.strip())
                resp.raise_for_status()
                video_path = out_dir / "input.mp4"
                with open(video_path, 'wb') as f:
                    f.write(resp.content)
        except Exception as e:
            raise HTTPException(status_code=400, detail=f"下载视频失败：{e}")
    else:
        raise HTTPException(status_code=400, detail="请上传视频或提供视频 URL")

    # 注册任务状态
    _tasks[task_id] = {
        "task_id": task_id,
        "format": fmt,
        "status": "processing",
        "phase": "extract",
        "percent": 0,
        "current_frame": 0,
        "total_frames": 0,
        "count": 0,
        "frames": [],
        "zip_url": None,
        "error": None,
        "created_at": time.time(),
    }

    # 后台执行抽帧
    _executor.submit(
        _extract_core,
        task_id, video_path, out_dir,
        fmt=fmt, frame_rate=frame_rate, time_start=ts,
        time_end=te, max_frames=max(1, min(200, int(max_frames))),
        name_prefix=name_prefix or "img",
        name_suffix_mode=name_suffix_mode or "_00001",
    )

    return {"task_id": task_id, "status": "processing"}


@router.get("/tasks/{task_id}")
async def get_task_status(task_id: str):
    """查询抽帧任务进度/结果（轮询接口）。"""
    if "/" in task_id or ".." in task_id:
        raise HTTPException(status_code=400, detail="非法路径")
    if task_id not in _tasks:
        raise HTTPException(status_code=404, detail="任务不存在或已过期")
    return _tasks[task_id]


@router.delete("/tasks/{task_id}")
async def delete_task(task_id: str):
    """删除任务及其临时文件。"""
    if "/" in task_id or ".." in task_id:
        raise HTTPException(status_code=400, detail="非法路径")
    if task_id in _tasks:
        del _tasks[task_id]
    out_dir = FRAMES_ROOT / task_id
    if out_dir.exists():
        shutil.rmtree(out_dir, ignore_errors=True)
    return {"ok": True}


@router.get("/frames/{task_id}/archive.zip")
async def get_frame_zip(task_id: str):
    """打包下载所有帧为 ZIP（必须在 {filename} 路由之前注册，否则会被通配符抢先匹配）。"""
    if "/" in task_id or ".." in task_id:
        raise HTTPException(status_code=400, detail="非法路径")
    base = FRAMES_ROOT / task_id

    if not base.exists():
        existing = [d.name for d in FRAMES_ROOT.iterdir() if d.is_dir()] if FRAMES_ROOT.exists() else []
        logger.warning(f"[archive.zip] 目录不存在: {base.resolve()}, 已有: {existing[:10]}")
        raise HTTPException(status_code=404, detail=f"任务目录不存在（task_id={task_id}）")

    # 收集所有图片文件
    exts = {'.jpg', '.jpeg', '.png', '.webp'}
    files = sorted([p for p in base.iterdir() if p.is_file() and p.suffix.lower() in exts])

    if not files:
        raise HTTPException(status_code=404, detail="该任务没有可下载的帧图片")

    import io
    import zipfile
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, 'w', zipfile.ZIP_DEFLATED, compresslevel=6) as zf:
        for p in files:
            try:
                zf.write(str(p), arcname=p.name)
            except Exception as e:
                logger.warning(f"ZIP 写入失败 {p.name}: {e}")
    buf.seek(0)

    return StreamingResponse(
        buf,
        media_type="application/zip",
        headers={
            "Content-Disposition": f'attachment; filename="frames_{task_id}.zip"',
            "Content-Length": str(buf.getbuffer().nbytes),
        },
    )


@router.get("/frames/{task_id}/{filename}")
async def get_frame(task_id: str, filename: str):
    if "/" in task_id or "/" in filename or ".." in filename:
        raise HTTPException(status_code=400, detail="非法路径")
    base = FRAMES_ROOT / task_id
    if not base.exists():
        raise HTTPException(status_code=404, detail="任务不存在或已过期")
    file_path = base / filename
    if not file_path.exists() or not file_path.is_file():
        raise HTTPException(status_code=404, detail="文件不存在")
    return FileResponse(str(file_path))
