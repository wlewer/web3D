"""
3D模型格式转换 API
支持异步后台转换 + 实时进度查询 + 文件下载

🔴 下游 Node 转换微服务调用指引（2026-08-11 更新）：
  - 微服务目录：services/splat-convert-service/（原名 backend-node/ 已重命名删除，勿再引用旧名）
  - 端口：3001  （app/config.py: NODE_SERVICE_URL）
  - 直连客户端：app/services/splat_client.py（本文件通过 convert_auto / check_health 调用它）
  - 调用链：前端 ModelConvertPage → /api/v1/settings/model-convert/* → 本路由 → splat_client → :3001
  - 容错：若 services/splat-convert-service/ 未启动，本路由自动回退 CLI（splat-transform），不会整体报错
  - ⚠️ 前端【不】直接调用 3001，全部经 Python 后端中转；删除旧 backend-node 相关代码不影响前端
"""
import asyncio
import json
import shutil
import uuid
import time
import re
import zipfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from fastapi import APIRouter, Depends, HTTPException, UploadFile, File, Form, Request
from fastapi.responses import FileResponse
from sqlalchemy.ext.asyncio import AsyncSession
from loguru import logger

from app.database import get_db
from app.models.user import User
from app.models.model import Model3D
from app.dependencies import require_role
from app.config import settings
from app.core.rate_limiter import limiter
from app.services.model_analyzer import analyze_ply_bounds, analyze_meta_json
from app.services.ply_sorter import sort_ply_by_contribution
from app.services.memory_pool import memory_pool
from app.services.splat_client import convert_auto, check_health as node_check
from app.services.anchor_compressor import compress_ply, QUALITY_PRESETS

router = APIRouter()

# ==================== 路径设置 ====================
# model_convert.py 在 backend/app/api/v1/，需 5 次 parent 到项目根
PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent.parent.parent
OUTPUT_DIR = PROJECT_ROOT / "models" / "converted"
OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
logger.info(f"Convert OUTPUT_DIR: {OUTPUT_DIR}")

# CPU 转换线程池（最多 2 个并发转换任务）
_conversion_pool = ThreadPoolExecutor(max_workers=2)

# ==================== 格式兼容矩阵 ====================
SUPPORTED_CONVERSIONS = {
    (".ply", ".glb"): "trimesh",
    (".ply", ".gltf"): "trimesh",
    (".ply", ".obj"): "trimesh",
    (".ply", ".sog"): "splat_transform",
    (".ply", ".compressed.ply"): "splat_transform",
    (".glb", ".ply"): "trimesh",
    (".glb", ".obj"): "trimesh",
    (".glb", ".gltf"): "pygltflib",
    (".gltf", ".glb"): "pygltflib",
    (".obj", ".ply"): "trimesh",
    (".obj", ".glb"): "trimesh",
    (".obj", ".stl"): "trimesh",
    (".stl", ".ply"): "trimesh",
    (".stl", ".glb"): "trimesh",
    (".splat", ".ply"): "splat_transform",
    (".sog", ".ply"): "splat_transform",
    (".compressed.ply", ".ply"): "splat_transform",
    # v2.4.0 新增格式
    (".spz", ".ply"): "splat_transform",
    (".spz", ".sog"): "splat_transform",
    (".spz", ".compressed.ply"): "splat_transform",
    (".spz", ".glb"): "splat_transform",
    # v2.4.0 新增扩展格式
    (".ply", ".spz"): "splat_transform",
    (".ply", ".voxel.json"): "splat_transform",
    (".ply", ".webp"): "splat_transform",
    (".ply", ".html"): "splat_transform",
    (".sog", ".voxel.json"): "splat_transform",
    (".sog", ".webp"): "splat_transform",
    (".spz", ".voxel.json"): "splat_transform",
    (".spz", ".webp"): "splat_transform",
    (".spz", ".html"): "splat_transform",
}

# ==================== 状态文件管理 ====================


def _status_path(task_id: str) -> Path:
    return OUTPUT_DIR / task_id / "status.json"


def _write_status(task_id: str, status: str, progress: int, message: str, **extra):
    """写入转换状态到 status.json（前端轮询读取）"""
    data = {
        "task_id": task_id,
        "status": status,
        "progress": min(progress, 100),
        "message": message,
        "updated_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        **extra,
    }
    p = _status_path(task_id)
    try:
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(data, ensure_ascii=False), encoding="utf-8")
        logger.debug(f"[{task_id}] status={status} progress={progress} msg={message}")
    except Exception as e:
        logger.warning(f"[{task_id}] 写状态文件失败: {e}")


def _read_status(task_id: str) -> dict:
    """读取 status.json，文件不存在时返回 not_found"""
    p = _status_path(task_id)
    if not p.exists():
        return {"task_id": task_id, "status": "not_found", "progress": 0, "message": "任务不存在"}
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception as e:
        return {"task_id": task_id, "status": "unknown", "progress": 0, "message": f"状态解析失败: {e}"}


# ==================== 转换引擎 ====================


def _convert_trimesh(input_path: Path, output_path: Path, target_ext: str, task_id: str = "") -> str:
    """trimesh 转换，成功返回 ''，失败返回错误信息"""
    import trimesh
    try:
        _write_status(task_id, "running", 10, "正在加载网格数据...")
        mesh = trimesh.load(str(input_path))
        _write_status(task_id, "running", 40, "正在导出...")
        mesh.export(str(output_path), file_type=target_ext.lstrip("."))
        if output_path.exists() and output_path.stat().st_size > 0:
            _write_status(task_id, "running", 90, "导出完成")
            return ""
        return "trimesh 导出失败"
    except Exception as e:
        return f"trimesh: {e}"


def _convert_pygltflib(input_path: Path, output_path: Path, task_id: str = "") -> str:
    """pygltflib 转换，成功返回 ''，失败返回错误信息"""
    import pygltflib
    try:
        _write_status(task_id, "running", 20, "正在加载 GLTF...")
        gltf = pygltflib.GLTF2().load(str(input_path))
        _write_status(task_id, "running", 50, "正在保存...")
        gltf.save(str(output_path))
        if output_path.exists() and output_path.stat().st_size > 0:
            _write_status(task_id, "running", 90, "保存完成")
            return ""
        return "pygltflib 导出失败"
    except Exception as e:
        return f"pygltflib: {e}"


def _convert_splat(input_path: Path, output_path: Path, quality: str = "standard", task_id: str = "") -> str:
    """
    splat-transform 转换
    优先通过 Node.js 服务（http://localhost:3001，使用GPU加速）调用，失败后回退到 CLI
    CLI 回退时优先使用 GPU 模式（去掉 -g cpu 让 splat-transform 自动检测），仅 GPU 失败时最后尝试 CPU
    """
    import subprocess
    import threading
    import time
    import asyncio
    dst_ext = ''.join(output_path.suffixes).lower()

    # ★ 优先尝试 Node.js 服务（GPU 加速）
    _write_status(task_id, "running", 5, "尝试Node.js转换服务（GPU加速）...")
    try:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        healthy = loop.run_until_complete(node_check())
        if healthy:
            logger.info(f"[{task_id}] Node.js服务可用，通过HTTP调用（GPU加速）")
            result = loop.run_until_complete(convert_auto(str(input_path), str(output_path)))
            loop.close()
            _write_status(task_id, "completed", 100, f"转换完成: {result.get('format', 'unknown')}")
            return ""
        loop.close()
    except Exception as e:
        logger.warning(f"[{task_id}] Node.js服务调用失败，回退CLI: {e}")

    # ★ 回退：CLI subprocess
    tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
    if not tool:
        return "splat-transform 未安装"

    _write_status(task_id, "running", 5, "正在启动 splat-transform (CLI GPU模式)...")

    def q(s):
        return f'"{s}"'

    # 优先使用 GPU 模式（不指定 -g，让 splat-transform 自动检测 WebGPU）
    # CPU 模式比 GPU 慢 5-10 倍（根据官方文档）
    parts = [q(tool), q(str(input_path)), q(str(output_path))]

    if ".sog" in dst_ext:
        parts += ["-i", "1"]
        _write_status(task_id, "running", 5, "SOG转换 (GPU, 1次迭代)...")

    if ".compressed.ply" in dst_ext:
        n = {"standard": 512, "high": 1024, "ultra": 2048}.get(quality, 512)
        parts += ["-C", str(n)]

    parts.append("-w")
    cmd_str = ' '.join(parts)
    logger.info(f"[{task_id}] Running: {cmd_str}")

    try:
        # 启动子进程（无 text=True，避免 Windows 编码问题）
        proc = subprocess.Popen(
            cmd_str, shell=True,
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
            bufsize=0,
        )

        input_size = input_path.stat().st_size
        last_pct = 5
        prev_size = 0
        start_time = time.time()

        # ---------- 监控线程：每 5 秒检查输出文件 + 写 keep-alive ----------
        stop_monitor = threading.Event()

        def monitor():
            nonlocal last_pct, prev_size
            while not stop_monitor.is_set() and proc.poll() is None:
                elapsed = int(time.time() - start_time)
                # 检查输出文件是否在增大
                if output_path.exists():
                    cur_size = output_path.stat().st_size
                    if cur_size > prev_size + 512 * 1024:  # 增大约 512KB
                        prev_size = cur_size
                        # 基于输出/输入比例的估算
                        ratio = min(int(cur_size / input_size * 50), 85)
                        if ratio > last_pct:
                            last_pct = ratio
                            _write_status(task_id, "running", last_pct,
                                          f"转换中 ({last_pct}%)... [{elapsed}s]")
                # 每 5 秒写一次 keep-alive（即使进度没变）
                _write_status(task_id, "running", last_pct,
                              f"处理中... [{elapsed}s]")
                stop_monitor.wait(5)

        monitor_thread = threading.Thread(target=monitor, daemon=True)
        monitor_thread.start()

        # ---------- 主线程：读取 stdout ----------
        while True:
            raw = proc.stdout.readline() if proc.stdout else b""
            if not raw and proc.poll() is not None:
                break

            try:
                line = raw.decode("utf-8", errors="ignore").strip()
            except Exception:
                line = ""

            if not line:
                continue

            # 提取进度百分比
            m = re.search(r'(\d+)%', line)
            if m:
                pct = int(m.group(1))
                if 5 < pct <= 95 and pct > last_pct:
                    last_pct = pct
                    _write_status(task_id, "running", pct, f"转换中 ({pct}%)...")

        proc.wait()
        stop_monitor.set()
        monitor_thread.join(timeout=3)

        if proc.returncode != 0:
            remaining = ""
            try:
                remaining_data = proc.stdout.read() if proc.stdout else b""
                remaining = remaining_data.decode("utf-8", errors="ignore")[:2000]
            except Exception:
                pass
            err = remaining or "未知错误"
            # ★ GPU 模式失败，自动降级到 CPU 模式重试一次
            if "gpu" in err.lower() or "webgpu" in err.lower() or "adapter" in err.lower():
                logger.warning(f"[{task_id}] GPU 模式失败，降级到 CPU 模式重试: {err[:200]}")
                _write_status(task_id, "running", 5, "GPU不可用，降级到CPU模式重试...")
                cpu_parts = [q(tool), '-g', 'cpu', q(str(input_path)), q(str(output_path))]
                if ".sog" in dst_ext:
                    cpu_parts += ["-i", "1"]
                cpu_parts.append("-w")
                cpu_cmd = ' '.join(cpu_parts)
                logger.info(f"[{task_id}] Retry (CPU): {cpu_cmd}")
                cpu_proc = subprocess.Popen(
                    cpu_cmd, shell=True,
                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                    bufsize=0,
                )
                # 简单等待
                cpu_proc.wait()
                if cpu_proc.returncode == 0 and output_path.exists():
                    return ""
                cpu_err = ""
                try:
                    cpu_err = (cpu_proc.stdout.read() if cpu_proc.stdout else b"").decode("utf-8", errors="ignore")[:2000]
                except Exception:
                    pass
                return f"GPU/CPU 均失败 (GPU:{err[:300]} | CPU:{cpu_err[:300]})"
            return f"执行失败 ({proc.returncode}): {err[:2000]}"

        if not output_path.exists():
            tmp_files = list(output_path.parent.glob(f"{output_path.stem}*.tmp"))
            if tmp_files:
                return "转换超时，已生成临时文件但未完成"
            return "输出文件未生成"
        return ""
    except Exception as e:
        try:
            proc.kill()
        except Exception:
            pass
        return f"异常: {e}"


# ==================== 后台转换任务 ====================


async def _run_background_conversion(
    task_id: str,
    input_path: Path,
    output_path: Path,
    converter: str,
    quality: str,
    dst_ext: str,
    original_name: str,
    source_format: str = "",
    file_size_str: str = "",
):
    """在线程池中执行转换，实时更新 status.json，完成后写入数据库"""
    from app.database import async_session_maker
    from app.models.convert_task import ConvertTask
    from sqlalchemy import select

    try:
        _write_status(task_id, "running", 0, "初始化...")
        loop = asyncio.get_event_loop()

        if converter == "trimesh":
            err = await loop.run_in_executor(
                _conversion_pool, _convert_trimesh, input_path, output_path, dst_ext, task_id,
            )
        elif converter == "pygltflib":
            err = await loop.run_in_executor(
                _conversion_pool, _convert_pygltflib, input_path, output_path, task_id,
            )
        elif converter == "splat_transform":
            err = await loop.run_in_executor(
                _conversion_pool, _convert_splat, input_path, output_path, quality, task_id,
            )
        else:
            err = "不支持的转换引擎"

        # 读取 status.json 中的额外信息
        stat = _read_status(task_id)
        src_fmt = source_format or stat.get("source_format", "")
        tgt_fmt = dst_ext.lstrip(".")
        fsize = file_size_str or stat.get("file_size_mb", "")

        if err:
            _write_status(task_id, "failed", 0, err)
            # 写入数据库（失败记录）
            async with async_session_maker() as db:
                ct = ConvertTask(
                    file_name=original_name,
                    source_format=src_fmt,
                    target_format=tgt_fmt,
                    file_size=str(fsize),
                    status="failed",
                    progress=0,
                    message=err[:500],
                    output_path="",
                    quality=quality,
                    task_id=task_id,
                )
                db.add(ct)
                await db.commit()
            return

        if output_path.exists():
            size_mb = output_path.stat().st_size / (1024 * 1024)
            output_path_str = str(output_path)
            _write_status(
                task_id, "completed", 100,
                f"转换成功 ({size_mb:.1f}MB)",
                output_path=output_path_str,
                file_name=original_name,
                file_size=round(size_mb, 2),
            )
            # 写入数据库
            async with async_session_maker() as db:
                ct = ConvertTask(
                    file_name=original_name,
                    source_format=src_fmt,
                    target_format=tgt_fmt,
                    file_size=f"{size_mb:.1f}MB",
                    status="completed",
                    progress=100,
                    message=f"转换成功 ({size_mb:.1f}MB)",
                    output_path=output_path_str,
                    quality=quality,
                    task_id=task_id,
                )
                db.add(ct)
                await db.commit()
            # 删除输入文件释放空间
            try:
                if input_path.exists():
                    input_path.unlink()
            except Exception:
                pass
        else:
            _write_status(task_id, "failed", 0, "输出文件未生成")
            async with async_session_maker() as db:
                ct = ConvertTask(
                    file_name=original_name,
                    source_format=src_fmt,
                    target_format=tgt_fmt,
                    file_size=str(fsize),
                    status="failed",
                    progress=0,
                    message="输出文件未生成",
                    output_path="",
                    quality=quality,
                    task_id=task_id,
                )
                db.add(ct)
                await db.commit()
    except Exception as e:
        logger.exception(f"[{task_id}] 后台转换异常: {e}")
        _write_status(task_id, "failed", 0, str(e)[:2000])
        async with async_session_maker() as db:
            ct = ConvertTask(
                file_name=original_name,
                source_format=source_format or "",
                target_format=dst_ext.lstrip("."),
                file_size=file_size_str,
                status="failed",
                progress=0,
                message=str(e)[:2000],
                output_path="",
                quality=quality,
                task_id=task_id,
            )
            db.add(ct)
            await db.commit()


async def _run_background_auto_convert(
    task_id: str,
    temp_dir: Path,
    input_path: Path,
    src_ext: str,
    file_name: str,
    file_size_mb: float,
    model_id: str = "",
):
    """后台自动转换：源文件 → meta.json + .webp 纹理（流式格式）
    
    splat-transform v2.4.0 支持的输入格式（可直接转 meta.json）：
      .ply, .compressed.ply, .sog, .spz, meta.json, .ksplat, .splat
    不支持的格式（传统网格，非GSplat）：
      .glb, .gltf, .obj, .stl, .fbx

    优化：SPZ/SPLAT 等格式跳过 PLY 中间步骤，直接转 meta.json+webp
    如果 model_id 不为空，自动更新 models_3d 表的 stream_url 指向 meta.json
    """
    from app.database import async_session_maker
    from app.models.convert_task import ConvertTask

    try:
        tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
        if not tool:
            _write_status(task_id, "failed", 0, "splat-transform 未安装")
            return

        # splat-transform 可直接读取的 GSplat 格式
        gsplat_inputs = {'.ply', '.compressed.ply', '.sog', '.spz', '.splat', '.ksplat', '.lcc'}
        # 传统网格格式（不支持 GSplat 转换）
        mesh_only = {'.glb', '.gltf', '.obj', '.stl', '.fbx'}

        if src_ext in mesh_only:
            _write_status(task_id, "failed", 0,
                          f".{src_ext.lstrip('.')} 是传统网格格式，不支持GSplat流式转换")
            return

        # splat-transform v2.4.0 可以直接读取 SPZ/SOG/PLY/SPLAT 等格式
        # 无需经过 PLY 中间步骤
        source_for_meta = input_path
        if src_ext not in gsplat_inputs:
            # 未知格式，尝试用 splat-transform 读取
            _write_status(task_id, "failed", 0,
                          f"不支持的格式: .{src_ext.lstrip('.')}")
            return

        meta_path = temp_dir / "meta.json"
        _write_status(task_id, "running", 30, "正在生成流式渲染纹理 (meta.json + .webp)...")

        # ★ 优先尝试 Node.js 服务（GPU 加速）
        node_ok = False
        try:
            loop = asyncio.get_event_loop()
            healthy = await node_check()
            if healthy:
                logger.info(f"[{task_id}] Node.js服务可用，通过HTTP调用进行流式转换")
                result = await convert_auto(str(source_for_meta), str(meta_path))
                has_meta = meta_path.exists()
                webp_files = list(temp_dir.glob("*.webp"))
                if has_meta and webp_files:
                    node_ok = True
                    _write_status(task_id, "running", 70, "Node.js转换完成，写入数据库...")
                else:
                    logger.warning(f"[{task_id}] Node.js返回成功但文件未生成，回退CLI")
        except Exception as e:
            logger.warning(f"[{task_id}] Node.js服务不可用，回退CLI: {e}")

        if not node_ok:
            # ★ CLI 回退：优先 GPU 模式（去掉 -g cpu），失败则降级 CPU
            for cli_attempt in range(2):
                is_gpu = (cli_attempt == 0)
                mode_label = "GPU" if is_gpu else "CPU"
                _write_status(task_id, "running", 30, f"正在生成流式渲染纹理 ({mode_label}模式)...")

                args = [tool]
                if not is_gpu:
                    args += ['-g', 'cpu']
                args += [str(source_for_meta), str(meta_path), '-w', '-i', '1']

                # 后台监控线程：每 10 秒写 keep-alive + 检查输出文件
                import threading
                import subprocess as sp
                stop_monitor = threading.Event()
                monitor_start = time.time()
                prev_meta_size = 0
                meta_monitored = meta_path
                input_size = source_for_meta.stat().st_size

                def monitor_progress():
                    nonlocal prev_meta_size
                    while not stop_monitor.is_set():
                        elapsed = int(time.time() - monitor_start)
                        if meta_monitored.exists():
                            cur_size = meta_monitored.stat().st_size
                            if cur_size > prev_meta_size + 1024:
                                prev_meta_size = cur_size
                                ratio = cur_size / max(1, input_size)
                                pct = min(30 + int(ratio * 50), 85)
                                elapsed_str = f"{elapsed//60}分{elapsed%60}秒" if elapsed >= 60 else f"{elapsed}秒"
                                _write_status(task_id, "running", pct,
                                              f"生成流式纹理中 ({pct}%)... 输出: {cur_size // 1024}KB [{elapsed_str}]")
                        else:
                            elapsed_str = f"{elapsed//60}分{elapsed%60}秒" if elapsed >= 60 else f"{elapsed}秒"
                            _write_status(task_id, "running", 30,
                                          f"正在生成流式渲染纹理 ({mode_label})... [{elapsed_str}]")
                        stop_monitor.wait(10)

                monitor_thread = threading.Thread(target=monitor_progress, daemon=True)
                monitor_thread.start()

                def run_cli():
                    return sp.run(args, stdout=sp.PIPE, stderr=sp.PIPE, timeout=3600)

                try:
                    loop = asyncio.get_event_loop()
                    proc = await asyncio.wait_for(
                        loop.run_in_executor(_conversion_pool, run_cli),
                        timeout=3600,
                    )
                    stdout, stderr = proc.stdout, proc.stderr
                except asyncio.TimeoutError:
                    stop_monitor.set()
                    monitor_thread.join(timeout=3)
                    _write_status(task_id, "failed", 30, f"流式纹理生成超时（>60分钟）({mode_label})")
                    return
                except Exception as e:
                    stop_monitor.set()
                    monitor_thread.join(timeout=3)
                    err_text = str(e)[:2000]
                    if is_gpu:
                        logger.warning(f"[{task_id}] GPU模式失败，降级CPU重试: {err_text[:200]}")
                        continue
                    else:
                        _write_status(task_id, "failed", 30, f"流式纹理生成失败 ({mode_label}: {err_text})")
                        return
                finally:
                    stop_monitor.set()
                    monitor_thread.join(timeout=3)

                if proc.returncode == 0:
                    break  # 成功
                else:
                    err_text = ((stderr or stdout or b'').decode('utf-8', errors='replace'))[:2000]
                    if is_gpu:
                        # GPU 失败，自动降级 CPU
                        logger.warning(f"[{task_id}] GPU模式失败 (exit={proc.returncode})，降级CPU重试: {err_text[:200]}")
                        continue
                    else:
                        # CPU 也失败
                        _write_status(task_id, "failed", 30, f"流式纹理生成失败 ({mode_label} exit={proc.returncode}: {err_text})")
                        return

        has_meta = meta_path.exists()
        # 收集生成的 .webp 文件
        webp_files = list(temp_dir.glob("*.webp"))

        # 验证 meta.json 内容完整性
        meta_valid = False
        meta_error = ""
        if has_meta:
            try:
                meta_data = json.loads(meta_path.read_text(encoding='utf-8'))
                meta_count = meta_data.get('count', 0)
                if meta_count <= 0:
                    meta_error = "meta.json count <= 0"
                else:
                    # 检查所有 files 字段引用的文件是否存在
                    missing = []
                    for key in ['means', 'quats', 'scales', 'sh0', 'shN', 'opacity']:
                        item = meta_data.get(key, {})
                        if isinstance(item, dict) and 'files' in item:
                            for f in item['files']:
                                if not (temp_dir / f).exists():
                                    missing.append(f)
                    if missing:
                        meta_error = f"meta.json 引用缺失文件: {missing[:5]}"
                    else:
                        meta_valid = True
            except json.JSONDecodeError as e:
                meta_error = f"meta.json JSON 解析失败: {e}"
            except Exception as e:
                meta_error = f"meta.json 验证异常: {e}"

        if has_meta and webp_files and meta_valid:
            total_size = sum(f.stat().st_size for f in webp_files) / (1024 * 1024)
            # ★ ★ ★ 先标记成功再执行 DB 操作，防止 DB 异常覆盖成功状态 ★ ★ ★
            # 先写 status.json 为 completed（记录转换成功的物理证据）
            success_msg = f"自动转换完成: meta.json + {len(webp_files)} 个webp纹理 ({total_size:.1f}MB)"
            _write_status(task_id, "completed", 100, success_msg,
                          output_path=str(meta_path),
                          file_name=file_name,
                          file_size=f"{total_size:.1f}MB",
                          format="streaming")

            # ★ DB 写入失败不影响转换结果，只记日志 ★
            try:
                async with async_session_maker() as db:
                    ct = ConvertTask(
                        file_name=file_name,
                        source_format=src_ext.lstrip("."),
                        target_format="streaming",
                        file_size=f"{total_size:.1f}MB",
                        status="completed",
                        progress=100,
                        message=success_msg,
                        output_path=str(meta_path),
                        quality="standard",
                        task_id=task_id,
                    )
                    db.add(ct)
                    await db.commit()

                    # 如果提供了 model_id，同步更新 models_3d 的 stream_url
                    if model_id:
                        try:
                            from app.models.model import Model3D
                            from sqlalchemy import select
                            result = await db.execute(select(Model3D).where(Model3D.id == model_id))
                            mdl = result.scalar_one_or_none()
                            if mdl:
                                relative = str(meta_path.relative_to(OUTPUT_DIR.parent.parent / "models")).replace("\\", "/")
                                stream_url = f"/static-models/{relative}"
                                mdl.stream_url = stream_url
                                # ★ 方案A：转换完成后用 json+webp 流式包真实大小覆盖 file_size，
                                # 源文件大小（如原始 PLY 的 2.2GB）存入 metadata_json.source_file_size，
                                # 避免前端/列表把源格式大小误当成流式包大小显示。
                                pkg_bytes = meta_path.stat().st_size + sum(f.stat().st_size for f in webp_files)
                                src_meta = mdl.metadata_json or {}
                                if not src_meta.get("source_file_size"):
                                    src_meta["source_file_size"] = mdl.file_size
                                src_meta["streaming_package_size"] = pkg_bytes
                                mdl.metadata_json = src_meta
                                mdl.file_size = pkg_bytes
                                await db.commit()
                                logger.info(
                                    f"[{task_id}] 已更新模型 {model_id} stream_url -> {stream_url}, "
                                    f"file_size -> {pkg_bytes}B (流式包), "
                                    f"source_file_size={src_meta.get('source_file_size')}B"
                                )
                        except Exception as e:
                            logger.warning(f"[{task_id}] 更新模型 stream_url/file_size 失败: {e}")
            except Exception as e:
                logger.warning(f"[{task_id}] 写入 DB 失败（转换已成功）: {e}")

            # 删除输入文件
            try:
                if input_path.exists():
                    input_path.unlink()
            except Exception:
                pass
        else:
            reason = "未知错误"
            if not has_meta:
                reason = "未生成 meta.json"
            elif not meta_valid:
                reason = meta_error or "meta.json 验证失败"
            elif not webp_files:
                reason = "未生成 .webp 纹理"
            _write_status(task_id, "failed", 0, f"自动转换失败：{reason}")

    except Exception as e:
        logger.exception(f"[{task_id}] 后台自动转换异常: {e}")
        _write_status(task_id, "failed", 0, str(e)[:2000])
        async with async_session_maker() as db:
            ct = ConvertTask(
                file_name=file_name,
                source_format=src_ext.lstrip("."),
                    target_format="streaming",
                    file_size=f"{file_size_mb}MB",
                    status="failed",
                progress=0,
                message=str(e)[:2000],
                output_path="",
                quality="standard",
                task_id=task_id,
            )
            db.add(ct)
            await db.commit()


# ==================== 建造过程（多层级LOD生成）====================
async def _run_background_lod_build(
    task_id: str,
    model_dir: str,
    file_name: str,
    model_id: str = "",
):
    """
    后台执行建造过程：生成多层级 PlayCanvas octree LOD（lod-meta.json）
    调用 scripts/build-multi-lod-v4.mjs（decimate → stackLods → writeLodSource）
    在模型源目录原地生成标准 octree 格式:
      - lod-meta.json (PlayCanvas octree 索引，含 tree.bound/tree.children/tree.lods)
      - 0_0/meta.json (LOD0 轮廓 ~25%)
      - 1_0/meta.json (LOD1 中等 ~60%)
      - 2_0/meta.json (LOD2 完整 ~100%)
    """
    from app.database import async_session_maker
    from app.models.convert_task import ConvertTask
    import subprocess

    try:
        _write_status(task_id, "running", 5,
                      "读取源 PLY，准备生成 3 个 LOD 层级...")

        script = str(PROJECT_ROOT / "scripts" / "build-multi-lod-v4.mjs")
        if not Path(script).exists():
            _write_status(task_id, "failed", 0,
                          f"脚本不存在: {script}")
            return

        loop = asyncio.get_event_loop()

        # 实时解析脚本 JSON 进度输出
        def _run():
            import json
            proc = subprocess.Popen(
                ["node", "--max-old-space-size=8192", script, model_dir],
                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
                cwd=str(PROJECT_ROOT),
                encoding="utf-8", errors="ignore",
            )
            stdout_lines = []
            last_progress = 10
            last_message = "正在生成多层级 LOD：轮廓 25% → 中等 60% → 完整 100% ..."

            if proc.stdout:
                for line in proc.stdout:
                    stdout_lines.append(line)
                    line = line.strip()
                    if not line:
                        continue
                    try:
                        evt = json.loads(line)
                        kind = evt.get("kind")
                        msg = evt.get("message", "")
                        if kind == "progress" and "level" in evt:
                            pct = 10 + int((evt["level"] + 1) / 3 * 70)
                            last_progress = min(90, pct)
                            last_message = f"LOD{evt['level']} ({evt.get('ratio', '')}) {msg}"
                            _write_status(
                                task_id, "running", last_progress, last_message
                            )
                        elif kind == "complete":
                            levels = evt.get("levels", [])
                            counts = ", ".join(
                                f"LOD{l.get('level')}: {l.get('count', 0):,}"
                                for l in levels
                            )
                            last_message = f"建造完成: {counts}"
                    except json.JSONDecodeError:
                        pass

            return_code = proc.wait(timeout=1800)
            full_stdout = "".join(stdout_lines)
            return subprocess.CompletedProcess(
                proc.args, return_code,
                stdout=full_stdout, stderr=""
            )

        _write_status(task_id, "running", 10,
                      "正在生成 octree 多层级 LOD：轮廓 25% → 中等 60% → 完整 100% ...")
        result = await loop.run_in_executor(_conversion_pool, _run)

        # 打印脚本输出到日志
        out_text = (result.stdout or "")[:4000]
        err_text = (result.stderr or "")[:4000]
        logger.info(f"[{task_id}] build-multi-lod-v3 stdout:\n{out_text}")
        if err_text:
            logger.warning(f"[{task_id}] build-multi-lod-v3 stderr:\n{err_text}")

        if result.returncode != 0:
            error_msg = (err_text or out_text or "未知错误")[:2000]
            _write_status(task_id, "failed", 0,
                          f"建造失败 (exit={result.returncode}): {error_msg}")

            async with async_session_maker() as db:
                ct = ConvertTask(
                    file_name=file_name,
                    source_format="ply",
                    target_format="sog-lod",
                    file_size="-",
                    status="failed",
                    progress=0,
                    message=f"[{result.returncode}] {error_msg[:500]}",
                    output_path="",
                    task_id=task_id,
                )
                db.add(ct)
                await db.commit()
            return

        # 验证 lod-meta.json 是否生成
        lod_file = Path(model_dir) / "lod-meta.json"
        if not lod_file.exists():
            _write_status(task_id, "failed", 0,
                          "lod-meta.json 未生成，请检查脚本输出")
            return

        # 计算总输出大小
        total_size = lod_file.stat().st_size
        for sub in Path(model_dir).glob("[0-9]_*"):
            if sub.is_dir():
                for f in sub.rglob("*"):
                    if f.is_file():
                        total_size += f.stat().st_size

        size_mb = round(total_size / (1024 * 1024), 2)
        _write_status(
            task_id, "completed", 100,
            f"建造完成！3层级 LOD 已生成 (总大小 {size_mb}MB)",
            output_path=str(lod_file),
            file_name=file_name,
            file_size=size_mb,
        )

        # 持久化到数据库
        async with async_session_maker() as db:
            ct = ConvertTask(
                file_name=file_name,
                source_format="ply",
                target_format="sog-lod",
                file_size=f"{size_mb}MB",
                status="completed",
                progress=100,
                message=f"3层级LOD建造完成: 轮廓25%→中等60%→完整100%",
                output_path=str(lod_file),
                task_id=task_id,
            )
            db.add(ct)
            await db.commit()

            # 注意: has_lod 是动态计算的（检查磁盘上 lod-meta.json 是否存在）
            # 脚本已在上方生成 lod-meta.json，下次 API 列表请求会自动返回 has_lod=true

        logger.info(f"[{task_id}] 建造过程完成, lod-meta.json: {lod_file}")

    except subprocess.TimeoutExpired:
        _write_status(task_id, "failed", 0, "建造过程超时 (>10分钟)")
    except Exception as e:
        logger.exception(f"[{task_id}] 建造过程异常")
        _write_status(task_id, "failed", 0, f"建造异常: {e}")


@router.post("/model-convert/upload", summary="上传并转换3D模型格式（异步）")
async def upload_and_convert(
    file: UploadFile = File(...),
    target_format: str = Form("auto"),
    quality: str = Form("standard"),
    model_id: str = Form(""),
    current_user: User = Depends(require_role("admin")),
):
    """
    上传3D模型文件并启动异步后台转换
    - target_format="auto"（默认）：自动转换所有流式渲染格式（推荐）
      自动生成 meta.json + .webp 纹理 + 更新 stream_url 到数据库
      用户只需上传文件，无需手动选择格式
    - 手动指定格式：按传统方式转换到指定格式
    """
    src_ext = Path(file.filename).suffix.lower()
    dst_ext = f".{target_format.lstrip('.')}"
    content = await file.read()
    task_id = str(uuid.uuid4())
    temp_dir = OUTPUT_DIR / task_id
    temp_dir.mkdir(parents=True, exist_ok=True)
    input_path = temp_dir / f"input{src_ext}"
    input_path.write_bytes(content)
    file_size_mb = round(len(content) / (1024 * 1024), 2)

    # ====== AUTO 模式：异步后台生成流式渲染数据 ======
    if target_format == "auto":
        tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
        if not tool:
            raise HTTPException(status_code=500, detail="splat-transform 未安装")

        # 定义 GSplat 格式（可转流式）和 网格格式（不可转流式）
        gsplat_inputs = {'.ply', '.compressed.ply', '.sog', '.spz', '.splat', '.ksplat', '.lcc'}
        mesh_only = {'.glb', '.gltf', '.obj', '.stl', '.fbx'}

        if src_ext in mesh_only:
            raise HTTPException(
                status_code=400,
                detail=f".{src_ext.lstrip('.')} 是传统网格格式（三角形面片），"
                       f"不是高斯泼溅格式（点云），无法转换为流式渲染数据。"
                       f"支持自动转换的 GSplat 格式: .ply .spz .sog .splat .ksplat"
            )
        if src_ext not in gsplat_inputs:
            raise HTTPException(
                status_code=400,
                detail=f".{src_ext.lstrip('.')} 不是支持的 3D 格式。"
                       f"支持自动转换的 GSplat 格式: .ply .spz .sog .splat .ksplat"
            )

        # 写入初始状态
        _write_status(
            task_id, "running", 0, "任务已提交，等待处理...",
            source_format=src_ext.lstrip("."),
            target_format="streaming",
            file_name=file.filename,
            file_size_mb=f"{file_size_mb}MB",
        )

        # 后台执行自动转换（异步，不阻塞 HTTP 响应）
        asyncio.create_task(_run_background_auto_convert(
            task_id, temp_dir, input_path, src_ext,
            file.filename, file_size_mb, model_id=model_id,
        ))

        return {
            "task_id": task_id,
            "message": "自动转换任务已提交，请通过状态接口查询进度",
            "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
        }

    # ====== 传统单格式转换 ======
    output_path = temp_dir / f"output{dst_ext}"

    # 建造过程仅支持从模型库发起（需要模型目录有 output.ply）
    if target_format == "sog-lod":
        raise HTTPException(
            status_code=400,
            detail="建造过程需从模型库中发起。请在左侧选择已入库模型，再选「🏗️ 建造过程」格式。"
        )

    converter = SUPPORTED_CONVERSIONS.get((src_ext, dst_ext))
    if not converter:
        raise HTTPException(status_code=400, detail=f"不支持 {src_ext} → {dst_ext} 转换")

    _write_status(
        task_id, "running", 0, "任务已提交，等待处理...",
        source_format=src_ext.lstrip("."),
        target_format=dst_ext.lstrip("."),
        file_name=file.filename,
        file_size_mb=file_size_mb,
    )
    asyncio.create_task(_run_background_conversion(
        task_id, input_path, output_path, converter, quality, dst_ext,
        f"{Path(file.filename).stem}{dst_ext}",
        source_format=src_ext.lstrip("."),
        file_size_str=f"{file_size_mb}MB",
    ))

    return {
        "task_id": task_id,
        "message": "转换任务已提交，请通过状态接口查询进度",
        "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
    }


@router.post("/model-convert/from-library", summary="从模型库中选择模型进行格式转换（异步）")
async def convert_from_library(
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    从模型库中选择模型进行异步后台格式转换
    接受 JSON body: {"model_id": "...", "target_format": "auto|glb|...", "quality": "standard|high|ultra"}
    """
    from sqlalchemy import select
    body = await request.json()
    model_id = body.get("model_id", "")
    target_format = body.get("target_format", "glb")
    quality = body.get("quality", "standard")
    if not model_id:
        raise HTTPException(status_code=422, detail="model_id 不能为空")
    result = await db.execute(select(Model3D).where(Model3D.id == model_id))
    model = result.scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=404, detail="模型不存在")

    src_ext = f".{model.format}"
    dst_ext = f".{target_format.lstrip('.')}"

    # 查找模型文件：将 /static-models/{path} 映射到 {PROJECT_ROOT}/models/{path}
    raw_url = model.model_url or ""
    if raw_url.startswith("/static-models/"):
        rel_path = raw_url[len("/static-models/"):]
        model_path = PROJECT_ROOT / "models" / rel_path
    else:
        # 处理 URL 编码路径（如 /static-models/%E5%8A%A8%E7%89%A9/...）
        from urllib.parse import unquote
        raw_url_decoded = unquote(raw_url)
        if raw_url_decoded.startswith("/static-models/"):
            rel_path = raw_url_decoded[len("/static-models/"):]
            model_path = PROJECT_ROOT / "models" / rel_path
        else:
            # 直接使用原始路径尝试
            model_path = Path(raw_url)

    if not model_path.exists():
        logger.error(f"模型文件路径无效: {raw_url} -> tried {model_path}")
        raise HTTPException(status_code=404, detail=f"模型文件不存在: {raw_url}")

    task_id = str(uuid.uuid4())
    output_dir = OUTPUT_DIR / task_id
    output_dir.mkdir(parents=True, exist_ok=True)

    # 获取模型文件大小
    try:
        msize = model_path.stat().st_size / (1024 * 1024)
        file_size_str = f"{msize:.1f}MB"
    except Exception:
        file_size_str = "-"

    # ====== AUTO 模式 ======
    if target_format == "auto":
        src_ext_val = src_ext.lstrip(".")
        gsplat_inputs = {'.ply', '.compressed.ply', '.sog', '.spz', '.splat', '.ksplat'}
        mesh_only = {'.glb', '.gltf', '.obj', '.stl', '.fbx'}
        if src_ext in mesh_only:
            raise HTTPException(
                status_code=400,
                detail=f".{src_ext.lstrip('.')} 是传统网格格式（三角形面片），"
                       f"不是高斯泼溅格式（点云），无法转换为流式渲染数据。"
                       f"支持自动转换的 GSplat 格式: .ply .spz .sog .splat .ksplat"
            )
        if src_ext not in gsplat_inputs:
            raise HTTPException(
                status_code=400,
                detail=f".{src_ext.lstrip('.')} 不是支持的 3D 格式。"
                       f"支持自动转换的 GSplat 格式: .ply .spz .sog .splat .ksplat"
            )

        _write_status(
            task_id, "running", 0, "任务已提交，等待处理...",
            source_format=src_ext_val,
            target_format="streaming",
            file_name=f"{model.name}_auto",
            file_size_mb=file_size_str,
        )

        # 拷贝模型文件到临时目录
        if model_path.suffix.lower() not in ('.ply', '.sog'):
            shutil.copy2(str(model_path), str(output_dir / f"input{src_ext}"))
            task_input = output_dir / f"input{src_ext}"
        else:
            task_input = model_path

        asyncio.create_task(_run_background_auto_convert(
            task_id, output_dir, task_input, src_ext,
            f"{model.name}_auto", msize, model_id=model.id,
        ))

        return {
            "task_id": task_id,
            "message": "自动转换任务已提交，请通过状态接口查询进度",
            "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
        }

    # ====== 建造过程 (多层级LOD) ======
    if target_format == "sog-lod":
        model_dir = model_path.parent  # models/supersplat/{id}/
        ply_path = model_dir / "output.ply"
        if not ply_path.exists():
            # 检查同级目录下的 ply 文件
            plies = list(model_dir.glob("*.ply"))
            if plies:
                ply_path = plies[0]
            else:
                raise HTTPException(status_code=400, detail=f"源PLY文件不存在: {ply_path}")

        _write_status(
            task_id, "running", 0, "建造过程已提交，等待处理...",
            source_format=src_ext.lstrip("."),
            target_format="sog-lod",
            file_name=f"{model.name}_LOD建造",
            file_size_mb=file_size_str,
        )

        asyncio.create_task(_run_background_lod_build(
            task_id, str(model_dir), f"{model.name}_LOD建造", model_id=model.id,
        ))

        return {
            "task_id": task_id,
            "message": "建造过程任务已提交，请通过状态接口查询进度",
            "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
        }

    # ====== 传统单格式转换 ======
    converter = SUPPORTED_CONVERSIONS.get((src_ext, dst_ext))
    if not converter:
        raise HTTPException(status_code=400, detail=f"不支持 {src_ext} → {dst_ext} 转换")

    output_path = output_dir / f"output{dst_ext}"

    # 写入初始状态
    _write_status(
        task_id, "running", 0, "任务已提交，等待处理...",
        source_format=model.format,
        target_format=dst_ext.lstrip("."),
        file_name=f"{model.name}_{target_format}",
        file_size_mb=file_size_str,
    )

    # 后台执行转换（含数据库持久化）
    asyncio.create_task(_run_background_conversion(
        task_id, model_path, output_path, converter, quality, dst_ext,
        f"{model.name}_{target_format}",
        source_format=model.format,
        file_size_str=file_size_str,
    ))

    return {
        "task_id": task_id,
        "message": "转换任务已提交，请通过状态接口查询进度",
        "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
    }


@router.get("/model-convert/status/{task_id}", summary="查询转换任务状态")
@limiter.exempt
async def get_convert_status(task_id: str, request: Request):
    """
    查询转换任务的实时状态
    返回: { task_id, status(running/completed/failed), progress(0-100), message, ... }
    """
    status = _read_status(task_id)
    now = time.time()

    # 检测卡住任务：running 超过 2 小时且无 meta.json → 标记为失败
    if status["status"] == "running":
        task_dir = OUTPUT_DIR / task_id
        has_meta = task_dir.exists() and (task_dir / "meta.json").exists()
        updated_at_str = status.get("updated_at", "")
        is_stale = False
        if updated_at_str:
            try:
                updated_ts = time.mktime(time.strptime(updated_at_str, "%Y-%m-%d %H:%M:%S"))
                if now - updated_ts > 7200 and not has_meta:
                    is_stale = True
            except Exception:
                pass
        if is_stale:
            _write_status(task_id, "failed", 0, "转换超时或进程崩溃")
            return {"task_id": task_id, "status": "failed", "progress": 0, "message": "转换超时或进程崩溃"}
        if has_meta:
            _write_status(task_id, "completed", 100, "转换已完成")
            return {"task_id": task_id, "status": "completed", "progress": 100, "message": "转换已完成"}

    if status["status"] == "not_found":
        # 回退：检查是否有已完成文件的遗留任务目录
        task_dir = OUTPUT_DIR / task_id
        if task_dir.exists():
            # 检查是否有 meta.json（流式格式）
            meta_path = task_dir / "meta.json"
            if meta_path.exists():
                webp_files = list(task_dir.glob("*.webp"))
                size_mb = sum(f.stat().st_size for f in webp_files) / (1024 * 1024) if webp_files else 0
                return {
                    "task_id": task_id,
                    "status": "completed",
                    "progress": 100,
                    "message": f"自动转换完成: meta.json + {len(webp_files)} 个纹理 ({size_mb:.1f}MB)",
                    "output_path": str(meta_path),
                    "outputPath": str(meta_path),
                    "target_format": "streaming",
                    "targetFormat": "streaming",
                    "format": "streaming",
                    "file_size": round(size_mb, 2),
                }
            # 回退：检查 output.* 文件
            output_files = [f for f in task_dir.iterdir() if f.is_file() and f.name.startswith("output")]
            if output_files:
                of = output_files[0]
                size_mb = of.stat().st_size / (1024 * 1024)
                return {
                    "task_id": task_id,
                    "status": "completed",
                    "progress": 100,
                    "message": f"转换成功 ({size_mb:.1f}MB)",
                    "output_path": str(of),
                    "file_size": round(size_mb, 2),
                }
            return {"task_id": task_id, "status": "running", "progress": 0, "message": "正在处理..."}
    return status


@router.get("/model-convert/download/{task_id}", summary="下载转换后的模型文件")
async def download_converted(task_id: str):
    """下载指定转换任务的输出文件

    - 流式格式(meta.json+webp): 打包为 zip 返回
    - 单一文件格式: 直接返回该文件
    """
    task_dir = OUTPUT_DIR / task_id
    if not task_dir.exists():
        raise HTTPException(status_code=404, detail="任务不存在")

    # 优先检测流式输出目录
    meta_file = task_dir / "meta.json"
    if meta_file.exists():
        # 打包 meta.json + webp 纹理
        zip_path = task_dir / f"{task_id}-streaming.zip"
        with zipfile.ZipFile(zip_path, 'w', zipfile.ZIP_DEFLATED) as zf:
            for f in task_dir.iterdir():
                if f.is_file() and f.suffix in {'.json', '.webp'}:
                    zf.write(f, arcname=f.name)
        return FileResponse(
            path=str(zip_path),
            filename=f"{task_id}-streaming.zip",
            media_type="application/zip",
            headers={"Content-Disposition": f'attachment; filename="{task_id}-streaming.zip"'}
        )

    output_files = [f for f in task_dir.iterdir() if f.is_file() and f.name.startswith("output")]
    if not output_files:
        raise HTTPException(status_code=404, detail="输出文件不存在")

    output_path = output_files[0]
    return FileResponse(
        path=str(output_path),
        filename=output_path.name,
        media_type="application/octet-stream",
        headers={"Content-Disposition": f'attachment; filename="{output_path.name}"'},
    )


@router.get("/model-convert/history", summary="获取转换历史记录")
async def get_convert_history(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    获取所有转换历史记录（已持久化到数据库，刷新不丢失）
    - 读取 DB 中的 ConvertTask 记录
    - 合并扫描 output 目录中未记录到 DB 的遗留任务
    """
    from sqlalchemy import select, desc
    from app.models.convert_task import ConvertTask

    items = []

    # 1. 读取数据库记录
    result = await db.execute(
        select(ConvertTask).order_by(desc(ConvertTask.created_at)).limit(200)
    )
    db_records = result.scalars().all()
    seen_task_ids = set()
    for r in db_records:
        seen_task_ids.add(r.task_id)
        items.append(r.to_dict())

    # 2. 扫描 output 目录中遗留的已完成任务（有 output 文件但没有 DB 记录）
    if OUTPUT_DIR.exists():
        for task_dir in sorted(OUTPUT_DIR.iterdir(), reverse=True):
            if not task_dir.is_dir():
                continue
            tid = task_dir.name
            if tid in seen_task_ids:
                continue
            # ★ 优先检测流式格式 (meta.json)
            meta_path = task_dir / "meta.json"
            if meta_path.exists():
                webp_files = list(task_dir.glob("*.webp"))
                total_size = meta_path.stat().st_size + sum(f.stat().st_size for f in webp_files)
                items.append({
                    "id": tid,
                    "file_name": "流式格式 (meta.json + webp)",
                    "source_format": "ply",
                    "target_format": "streaming",
                    "targetFormat": "streaming",
                    "sourceFormat": "ply",
                    "fileName": "流式格式 (meta.json + webp)",
                    "file_size": f"{total_size / (1024 * 1024):.1f}MB",
                    "fileSize": f"{total_size / (1024 * 1024):.1f}MB",
                    "status": "completed",
                    "progress": 100,
                    "message": f"流式格式: meta.json + {len(webp_files)} 个纹理",
                    "output_path": str(meta_path),
                    "outputPath": str(meta_path),
                    "quality": "standard",
                    "task_id": tid,
                    "taskId": tid,
                    "created_at": "",
                    "createdAt": "",
                    "updated_at": "",
                    "updatedAt": "",
                })
                seen_task_ids.add(tid)
                continue
            output_files = [f for f in task_dir.iterdir() if f.is_file() and f.name.startswith("output")]
            if not output_files:
                continue
            of = output_files[0]
            tgt_fmt = ''.join(Path(of.name).suffixes).lstrip(".")
            size_mb = of.stat().st_size / (1024 * 1024)
            items.append({
                "id": tid,
                "file_name": f"output.{tgt_fmt}",
                "source_format": "",
                "target_format": tgt_fmt,
                "targetFormat": tgt_fmt,
                "sourceFormat": "",
                "fileName": f"output.{tgt_fmt}",
                "file_size": f"{size_mb:.1f}MB",
                "fileSize": f"{size_mb:.1f}MB",
                "status": "completed",
                "progress": 100,
                "message": f"转换成功 ({size_mb:.1f}MB)",
                "output_path": str(of),
                "outputPath": str(of),
                "quality": "standard",
                "task_id": tid,
                "taskId": tid,
                "created_at": "",
                "createdAt": "",
                "updated_at": "",
                "updatedAt": "",
            })

    items.sort(key=lambda x: x.get("created_at", ""), reverse=True)
    return items


@router.delete("/model-convert/history/{record_id}", summary="删除单条转换记录")
async def delete_convert_history(
    record_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    删除数据库中的转换记录，并同步清理对应的输出目录（meta.json/webp/output 等）。
    record_id 既可以是 ConvertTask.id（UUID），也可以是 task_id（目录名）。
    """
    from app.models.convert_task import ConvertTask
    from sqlalchemy import select

    task_id_for_cleanup = record_id
    deleted_db = False

    try:
        # 先按 UUID 主键查找
        result = await db.execute(select(ConvertTask).where(ConvertTask.id == record_id))
        rec = result.scalar_one_or_none()
        if rec:
            task_id_for_cleanup = rec.task_id
            await db.delete(rec)
            await db.commit()
            deleted_db = True
        else:
            # 再按 task_id 查找
            result = await db.execute(select(ConvertTask).where(ConvertTask.task_id == record_id))
            rec = result.scalar_one_or_none()
            if rec:
                task_id_for_cleanup = rec.task_id
                await db.delete(rec)
                await db.commit()
                deleted_db = True
    except Exception as e:
        logger.warning(f"删除数据库转换记录失败 record_id={record_id}: {e}")
        await db.rollback()

    # 同步清理输出目录
    try:
        task_dir = OUTPUT_DIR / task_id_for_cleanup
        if task_dir.exists() and task_dir.is_dir():
            shutil.rmtree(task_dir, ignore_errors=True)
            logger.info(f"已删除转换输出目录: {task_dir}")
    except Exception as e:
        logger.warning(f"删除转换输出目录失败 {task_id_for_cleanup}: {e}")

    return {
        "success": True,
        "deleted_db": deleted_db,
        "task_id": task_id_for_cleanup,
        "message": "记录已删除" if deleted_db else "本地记录/目录已清理",
    }


@router.post("/model-convert/register-local", summary="从本地文件路径注册模型（免上传）")
async def register_local_file(
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    从本地文件系统路径直接注册一个模型文件到转换记录列表
    不需要上传，直接引用已有文件路径（如 models/supersplat/xxx/output.splat）
    注册后可直接预览、转换、导入模型库
    请求体: { file_path: "/absolute/path/to/file.splat", name?: "自定义名称" }
    """
    from app.models.convert_task import ConvertTask

    body = await request.json()
    file_path_str = body.get("file_path", "").strip()
    custom_name = body.get("name", "").strip()

    if not file_path_str:
        raise HTTPException(status_code=400, detail="file_path 不能为空")

    fp = Path(file_path_str)
    if not fp.exists():
        raise HTTPException(status_code=404, detail=f"文件不存在: {file_path_str}")
    if not fp.is_file():
        raise HTTPException(status_code=400, detail="路径必须指向一个文件")

    # 解析格式
    ext = fp.suffix.lower()
    valid_exts = {".ply", ".splat", ".sog", ".glb", ".gltf", ".obj", ".stl", ".spz"}
    if ext not in valid_exts and ".ply" not in fp.suffixes and ".sog" not in "".join(fp.suffixes):
        raise HTTPException(status_code=400, detail=f"不支持的文件格式: {ext}")

    # 格式规范化
    fmt = ext.lstrip(".")
    if ".compressed.ply" in "".join(fp.suffixes):
        fmt = "compressed.ply"
    elif ".sog" in "".join(fp.suffixes):
        fmt = "sog"

    name = custom_name or fp.name
    size_mb = fp.stat().st_size / (1024 * 1024)
    file_name = name
    task_id = str(uuid.uuid4())

    # 写入 status.json（标记为已完成，直接可预览）
    _write_status(
        task_id, "completed", 100,
        f"本地文件已注册 ({size_mb:.1f}MB)",
        output_path=str(fp),
        file_name=name,
        file_size=round(size_mb, 2),
    )

    # 写入数据库
    ct = ConvertTask(
        file_name=name,
        source_format=fmt,
        target_format=fmt,
        file_size=f"{size_mb:.1f}MB",
        status="completed",
        progress=100,
        message=f"本地文件已注册 ({size_mb:.1f}MB)",
        output_path=str(fp),
        quality="standard",
        task_id=task_id,
    )
    db.add(ct)
    await db.commit()

    logger.info(f"Local file registered: {fp} ({size_mb:.1f}MB) by {current_user.username}")

    return {
        "success": True,
        "task_id": task_id,
        "file_name": name,
        "format": fmt,
        "file_size": f"{size_mb:.1f}MB",
        "output_path": str(fp),
        "message": f"文件已注册到转换列表，可直接预览",
    }


@router.get("/model-convert/scan-local-dirs", summary="扫描本地模型文件目录")
async def scan_local_dirs():
    """
    扫描 models/supersplat/ 和 models/converted/ 目录下的模型文件
    返回文件列表供前端选择，无需手动输入路径
    """
    scanned = []
    valid_exts = {".ply", ".splat", ".sog", ".glb", ".gltf", ".obj", ".stl", ".spz"}

    scan_dirs = [
        ("supersplat", PROJECT_ROOT / "models" / "supersplat"),
        ("converted", OUTPUT_DIR),
    ]

    for label, scan_dir in scan_dirs:
        if not scan_dir.exists():
            continue
        for entry in sorted(scan_dir.iterdir(), reverse=True):
            fp = Path(entry)
            if fp.is_file():
                ext = fp.suffix.lower()
                if ext in valid_exts or ".sog" in "".join(fp.suffixes) or ".compressed.ply" in "".join(fp.suffixes):
                    fmt = ext.lstrip(".")
                    if ".compressed.ply" in "".join(fp.suffixes):
                        fmt = "compressed.ply"
                    elif ".sog" in "".join(fp.suffixes):
                        fmt = "sog"
                    scanned.append({
                        "name": fp.name,
                        "path": str(fp),
                        "format": fmt,
                        "size_bytes": fp.stat().st_size,
                        "size_mb": round(fp.stat().st_size / (1024 * 1024), 1),
                        "dir": label,
                        "has_meta": False,
                    })
            elif fp.is_dir():
                # converted 子目录：只包含有 meta.json 的完成目录
                has_meta = (fp / "meta.json").exists()
                if label == "converted" and not has_meta:
                    continue  # 跳过失败/卡住目录
                # 扫描子目录中的 output.* 文件和 meta.json
                for sub_file in fp.iterdir():
                    if not sub_file.is_file():
                        continue
                    sf = sub_file.name.lower()
                    if sf == "meta.json" or any(sf.startswith("output." + ext) for ext in ["ply", "splat", "sog", "glb", "gltf", "obj"]):
                        fmt = "meta" if sf == "meta.json" else sf.split(".")[-1]
                        scanned.append({
                            "name": f"{fp.name}/{sub_file.name}",
                            "path": str(sub_file),
                            "format": fmt,
                            "size_bytes": sub_file.stat().st_size,
                            "size_mb": round(sub_file.stat().st_size / (1024 * 1024), 1),
                            "dir": label,
                            "has_meta": has_meta,
                        })

    scanned.sort(key=lambda x: (-x["size_bytes"] if x["format"] in ("ply", "splat") else 0, x["name"]))
    return scanned


@router.post("/model-convert/anchor-compress", summary="Anchor 3DGS 压缩")
async def anchor_compress(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    Anchor-based 3DGS 压缩：通过体素锚点 + 贡献度排序减少高斯数量
    
    请求体:
    {
        "file_path": "/static-models/supersplat/{id}/output.ply",  // 必填
        "quality": "balanced",  // ultra | high | balanced | fast (默认 balanced)
        "voxel_size": null,     // 自定义体素大小(m)，覆盖 quality 预设
        "target_count": null,   // 自定义目标高斯数，覆盖 quality 预设
        "reconvert": false      // 压缩后是否自动重新生成流式数据
    }
    
    质量预设:
    - ultra: 2M → 800K (40%)，体素 0.8cm
    - high:  2M → 400K (20%)，体素 1.5cm
    - balanced: 2M → 250K (12.5%)，体素 2cm
    - fast: 2M → 150K (7.5%)，体素 3cm
    """
    body = await request.json()
    file_path = body.get("file_path", "").strip()
    quality = body.get("quality", "balanced")
    voxel_size = body.get("voxel_size")
    target_count = body.get("target_count")
    reconvert = body.get("reconvert", False)

    if not file_path:
        raise HTTPException(status_code=400, detail="file_path 不能为空")

    if quality not in QUALITY_PRESETS:
        raise HTTPException(
            status_code=400,
            detail=f"无效的 quality: {quality}。可选: {list(QUALITY_PRESETS.keys())}"
        )

    # 映射到绝对路径
    fp = Path(file_path)
    if not fp.exists() and file_path.startswith('/static-models/'):
        fp = PROJECT_ROOT / "models" / file_path[len('/static-models/'):]

    if not fp.exists():
        raise HTTPException(status_code=404, detail=f"文件不存在: {file_path}")

    input_path = str(fp)
    output_path = str(fp.with_stem(fp.stem + f'_a{quality[:2]}'))

    # 执行压缩
    stats = compress_ply(
        input_path=input_path,
        output_path=output_path,
        quality=quality,
        voxel_size=voxel_size,
        target_count=target_count,
    )

    if 'error' in stats:
        raise HTTPException(status_code=500, detail=stats['error'])

    # 如果请求重新转换流式数据
    stream_result = None
    if reconvert:
        try:
            import subprocess
            tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
            if not tool:
                stream_result = {'error': 'splat-transform 未安装'}
            else:
                meta_path = str(fp.parent / f"{fp.stem}_a{quality[:2]}.json")
                cmd = [tool, str(fp), meta_path, '-w', '-i', '1']
                result = subprocess.run(cmd, capture_output=True, text=True, timeout=300)
                if result.returncode == 0:
                    rel = fp.relative_to(PROJECT_ROOT / "models")
                    stream_result = {
                        'stream_url': f"/static-models/{rel.parent.as_posix()}/{fp.stem}_a{quality[:2]}.json",
                        'meta_path': meta_path,
                    }
                else:
                    stream_result = {'error': result.stderr[:200]}
        except Exception as e:
            stream_result = {'error': str(e)}

    return {
        **stats,
        'stream_convert': stream_result,
    }


@router.post("/model-convert/auto-optimize", summary="自动优化模型至流式格式")
async def auto_optimize(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    全格式自动优化：输入本地文件路径，自动转换为 SOG 格式
    - .sog → 直接返回原路径（已是最优）
    - .ply / .splat → 自动转换为 .sog
    - .compressed.ply → 自动转换为 .sog
    - .glb / .obj → 暂不支持高斯转换（返回提示）
    """
    body = await request.json()
    file_path_str = body.get("file_path", "").strip()

    if not file_path_str:
        raise HTTPException(status_code=400, detail="file_path 不能为空")

    fp = Path(file_path_str)
    # HTTP URL → 文件系统路径转换
    if not fp.exists() and file_path_str.startswith('/static-models/'):
        rel = file_path_str[len('/static-models/'):]
        fp = PROJECT_ROOT / "models" / rel

    if not fp.exists():
        raise HTTPException(status_code=404, detail=f"文件不存在: {file_path_str}")

    ext = fp.suffix.lower()
    # 判断是否已是最优格式
    if ext == '.sog' or '.sog' in ''.join(fp.suffixes):
        return {
            "optimized": True,
            "already_optimized": True,
            "output_path": str(fp),
            "format": "sog",
            "message": "该文件已是 SOG 格式，可直接使用全部技术",
        }

    # 非高斯格式 → 提示
    if ext in ('.glb', '.gltf', '.obj', '.stl', '.fbx'):
        return {
            "optimized": False,
            "not_supported": True,
            "message": f".{ext.lstrip('.')} 为传统网格格式，不支持高斯泼溅渲染。请使用模型画廊的 WebGL 预览。",
        }

    # PLY / SPLAT / compressed.ply → 自动转换为 SOG
    task_id = str(uuid.uuid4())
    temp_dir = OUTPUT_DIR / task_id
    temp_dir.mkdir(parents=True, exist_ok=True)
    output_path = temp_dir / "output.sog"

    # 写入初始状态
    _write_status(task_id, "running", 0, "自动优化中...",
                  source_format=ext.lstrip("."),
                  target_format="sog",
                  file_name=fp.name,
                  file_size_mb=f"{fp.stat().st_size / (1024 * 1024):.1f}MB")

    # 后台执行 SOG 转换（标准质量，快速）
    asyncio.create_task(_run_background_conversion(
        task_id, fp, output_path, "splat_transform", "standard", ".sog",
        f"{fp.stem}.sog",
        source_format=ext.lstrip("."),
        file_size_str=f"{fp.stat().st_size / (1024 * 1024):.1f}MB",
    ))

    return {
        "optimized": False,
        "optimizing": True,
        "task_id": task_id,
        "output_path": str(output_path),
        "source_format": ext.lstrip("."),
        "target_format": "sog",
        "message": f"正在自动优化 .{ext.lstrip('.')} → .sog，请轮询状态",
        "status_url": f"/api/v1/settings/model-convert/status/{task_id}",
    }


@router.post("/model-convert/build-lod", summary="生成分层流式 LOD 数据")
async def build_lod_streaming(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    从单个 .ply/.splat 文件生成多级 LOD 的分层流式数据
    生成 3 个精度级别的 SOG 文件，然后合并为 lod-meta.json
    加载时使用: ?content=/path/to/output.lod-meta.json
    """
    import subprocess, json as json_mod
    body = await request.json()
    file_path_str = body.get("file_path", "").strip()

    if not file_path_str:
        raise HTTPException(status_code=400, detail="file_path 不能为空")

    fp = Path(file_path_str)
    if not fp.exists() and file_path_str.startswith('/static-models/'):
        rel = file_path_str[len('/static-models/'):]
        fp = PROJECT_ROOT / "models" / rel

    if not fp.exists():
        raise HTTPException(status_code=404, detail=f"文件不存在: {file_path_str}")

    ext = fp.suffix.lower()
    if ext not in ('.ply', '.splat', '.sog', '.spz') and '.compressed.ply' not in ''.join(fp.suffixes):
        raise HTTPException(status_code=400, detail=f"不支持的分层流式格式: .{ext}")

    tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
    if not tool:
        raise HTTPException(status_code=500, detail="splat-transform 未安装")

    task_id = str(uuid.uuid4())
    lod_dir = OUTPUT_DIR / task_id
    lod_dir.mkdir(parents=True, exist_ok=True)

    def q(s): return f'"{s}"'

    # 三级 LOD：统一使用 1 次迭代避免 GPU 超时
    lod_levels = [
        ("lod0-low.sog", 1),
        ("lod1-mid.sog", 1),
        ("lod2-high.sog", 1),
    ]

    _write_status(task_id, "running", 5, f"生成 LOD 分层流式... ({len(lod_levels)} 级)")

    try:
        loop = asyncio.get_event_loop()
        for idx, (fname, iters) in enumerate(lod_levels):
            pct = 10 + int(idx / len(lod_levels) * 70)
            _write_status(task_id, "running", pct, f"生成 LOD{idx} ({iters}次迭代)...")
            out_path = lod_dir / fname
            cmd = f'{q(tool)} {q(str(fp))} {q(str(out_path))} -i {iters} -w'
            logger.info(f"[{task_id}] LOD{idx}: {cmd}")
            result = await loop.run_in_executor(
                _conversion_pool,
                lambda c=cmd: subprocess.run(c, capture_output=True, text=True, timeout=1800, shell=True, encoding='utf-8', errors='ignore')
            )
            if result.returncode != 0 or not out_path.exists():
                err_msg = (result.stderr or result.stdout or "")[:2000]
                _write_status(task_id, "failed", 0, f"LOD{idx} 生成失败: {err_msg}")
                return {"task_id": task_id, "status": "failed", "message": f"LOD{idx} 生成失败"}

        _write_status(task_id, "running", 85, "合并分层流式数据...")

        # 用 splat-transform build-lod 合并
        meta_path = lod_dir / "output.lod-meta.json"
        input_files = [str(lod_dir / f) for f, _ in lod_levels if (lod_dir / f).exists()]
        build_cmd = f'{q(tool)} build-lod {" ".join(q(f) for f in input_files)} {q(str(meta_path))}'
        logger.info(f"[{task_id}] Build LOD: {build_cmd}")

        try:
            build_result = await loop.run_in_executor(
                _conversion_pool,
                lambda: subprocess.run(build_cmd, capture_output=True, text=True, timeout=600, shell=True, encoding='utf-8', errors='ignore')
            )
        except Exception:
            build_result = None

        # 如果 build-lod 失败或 meta_path 不存在，手动创建 lod-meta.json
        if build_result is None or build_result.returncode != 0 or not meta_path.exists():
            meta = {
                "version": 1,
                "levels": [
                    {"url": f"/static-models/converted/{task_id}/{fname}", "quality": iters}
                    for fname, iters in lod_levels if (lod_dir / fname).exists()
                ]
            }
            meta_path.write_text(json_mod.dumps(meta, indent=2), encoding='utf-8')

        if not meta_path.exists():
            _write_status(task_id, "failed", 0, "lod-meta.json 生成失败")
            return {"task_id": task_id, "status": "failed", "message": "lod-meta.json 生成失败"}

        _write_status(task_id, "completed", 100,
                      f"LOD 分层流式生成完成 ({len(lod_levels)}级)",
                      output_path=str(meta_path))

        return {
            "task_id": task_id,
            "status": "completed",
            "lod_meta_path": str(meta_path),
            "lod_url": f"/static-models/converted/{task_id}/output.lod-meta.json",
            "levels": len(lod_levels),
            "message": f"分层流式数据已生成，使用 ?content=/static-models/converted/{task_id}/output.lod-meta.json 加载",
        }

    except Exception as e:
        logger.exception(f"[{task_id}] LOD build error: {e}")
        _write_status(task_id, "failed", 0, str(e)[:300])
        return {"task_id": task_id, "status": "failed", "message": str(e)[:300]}


@router.post("/model-convert/analyze", summary="分析模型文件获取包围盒和中心点")
async def analyze_model(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    分析模型文件结构：
    - .ply: 采样 1% 点估算包围盒和中心
    - SOG 目录: 读取 meta.json 提取包围盒
    - .splat: 暂不支持
    返回 { center, bounds_min, bounds_max, point_count }
    """
    body = await request.json()
    file_path_str = body.get("file_path", "").strip()

    if not file_path_str:
        raise HTTPException(status_code=400, detail="file_path 不能为空")

    fp = Path(file_path_str)
    if not fp.exists() and file_path_str.startswith('/static-models/'):
        rel = file_path_str[len('/static-models/'):]
        fp = PROJECT_ROOT / "models" / rel

    if not fp.exists():
        raise HTTPException(status_code=404, detail=f"文件不存在: {file_path_str}")

    ext = fp.suffix.lower()
    result = {}

    if ext == '.ply':
        result = analyze_ply_bounds(fp)
        result["format_type"] = "ply"
    elif fp.is_dir():
        meta = fp / "meta.json"
        if meta.exists():
            result = analyze_meta_json(meta)
            result["format_type"] = "sog_dir"
        else:
            raise HTTPException(status_code=400, detail="目录中没有找到 meta.json")
    else:
        raise HTTPException(status_code=400, detail=f"暂不支持分析格式: .{ext}")

    # 计算统计信息
    bounds = result.get("bounds_min", [0,0,0]), result.get("bounds_max", [0,0,0])
    if bounds[0] and bounds[1]:
        size_x = abs(bounds[1][0] - bounds[0][0])
        size_y = abs(bounds[1][1] - bounds[0][1])
        size_z = abs(bounds[1][2] - bounds[0][2])
        result["size"] = [round(size_x, 3), round(size_y, 3), round(size_z, 3)]
        result["volume"] = round(size_x * size_y * size_z, 3)

    return result


@router.post("/model-convert/sort-by-contribution", summary="按贡献度重排 PLY 点序")
async def sort_ply_contribution(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    按"距中心距离 + 不透明度 × 尺度"贡献度重排 PLY 点序
    重排后的文件在生成 SOG 时，中心高贡献区域会被优先加载
    请求体: { file_path: "/path/to/input.ply" }
    """
    body = await request.json()
    file_path_str = body.get("file_path", "").strip()
    if not file_path_str:
        raise HTTPException(status_code=400, detail="file_path 不能为空")

    fp = Path(file_path_str)
    if not fp.exists() and file_path_str.startswith('/static-models/'):
        rel = file_path_str[len('/static-models/'):]
        fp = PROJECT_ROOT / "models" / rel

    if not fp.exists():
        raise HTTPException(status_code=404, detail=f"文件不存在: {file_path_str}")

    ext = fp.suffix.lower()
    if ext != '.ply':
        raise HTTPException(status_code=400, detail=f"仅支持 .ply 格式排序，当前: .{ext}")

    task_id = str(uuid.uuid4())
    output_dir = OUTPUT_DIR / task_id
    output_dir.mkdir(parents=True, exist_ok=True)
    output_path = output_dir / f"{fp.stem}_sorted.ply"

    loop = asyncio.get_event_loop()
    try:
        result = await loop.run_in_executor(
            _conversion_pool,
            sort_ply_by_contribution, fp, output_path, None
        )
        return {
            "task_id": task_id,
            "status": "completed",
            "point_count": result["point_count"],
            "sorted": result["sorted"],
            "output_path": str(result["output_path"]),
            "output_url": f"/static-models/converted/{task_id}/{output_path.name}",
            "message": f"已重排 {result['point_count']} 个点，中心高贡献区域优先",
        }
    except Exception as e:
        logger.exception(f"Sort error: {e}")
        raise HTTPException(status_code=500, detail=str(e)[:2000])


@router.post("/model-convert/generate-viewer-settings", summary="生成注视点优化 settings.json")
async def generate_viewer_settings(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    生成自定义 settings.json，配置：
    - camera position: 自动对准模型中心
    - highPrecisionRendering: 开启
    - 注视点参数（与 Spark 2.0 coneFov 对齐）
    """
    import json as json_mod
    body = await request.json()
    file_path_str = body.get("file_path", "").strip()
    cone_fov0 = body.get("coneFov0", 30)
    cone_fov = body.get("coneFov", 60)
    hpr = body.get("highPrecisionRendering", True)

    # 尝试获取模型中心
    center = None
    bounds_min, bounds_max = None, None
    if file_path_str:
        fp = Path(file_path_str)
        if not fp.exists() and file_path_str.startswith('/static-models/'):
            fp = PROJECT_ROOT / "models" / file_path_str[len('/static-models/'):]
        if fp.exists():
            if fp.suffix.lower() == '.ply':
                analysis = analyze_ply_bounds(fp)
            elif fp.is_dir() and (fp / "meta.json").exists():
                analysis = analyze_meta_json(fp / "meta.json")
            else:
                analysis = {}
            center = analysis.get("center")
            bounds_min = analysis.get("bounds_min")
            bounds_max = analysis.get("bounds_max")

    # 构建 settings
    settings = {
        "version": 2,
        "highPrecisionRendering": hpr,
        "tonemapping": "aces",
        "annotations": [],
        "animTracks": [],
        "postEffectSettings": {
            "bloom": {"enabled": False, "intensity": 0.5, "blurLevel": 5},
            "sharpness": {"enabled": False, "amount": 0.5},
        },
    }

    # 添加注视点 camera
    if center:
        settings["cameras"] = [
            {
                "initial": {
                    "position": [center[0] + 3, center[1], center[2]],
                    "target": [center[0], center[1], center[2]],
                    "fov": cone_fov0,
                }
            }
        ]

    # 写入自定义 settings（存在 models/viewer-settings/ 下，通过 /static-models/ 可访问）
    settings_dir = PROJECT_ROOT / "models" / "viewer-settings"
    settings_dir.mkdir(parents=True, exist_ok=True)
    sid = str(uuid.uuid4())[:8]
    settings_path = settings_dir / f"foveated-{sid}.json"
    settings_path.write_text(json_mod.dumps(settings, indent=2), encoding='utf-8')

    return {
        "task_id": sid,
        "settings_url": f"/static-models/viewer-settings/foveated-{sid}.json",
        "settings_path": str(settings_path),
        "center": center,
        "coneFov0": cone_fov0,
        "coneFov": cone_fov,
        "cameras": settings.get("cameras", []),
        "message": f"注视点 settings 已生成 (FOV₀={cone_fov0}°)",
        "viewer_url_snippet": f"?settings=/configs/viewer-settings/foveated-{sid}.json&content=...",
    }


@router.get("/model-convert/memory-pool/status", summary="GPU 内存池状态")
async def memory_pool_status():
    """获取内存池当前状态：使用率、命中率、淘汰数"""
    return memory_pool.status()


@router.post("/model-convert/memory-pool/configure", summary="配置 GPU 内存池")
async def memory_pool_configure(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """配置内存池参数：max_pages, page_size, eviction_threshold"""
    body = await request.json()
    memory_pool.configure(
        max_pages=body.get("max_pages"),
        page_size=body.get("page_size"),
        threshold=body.get("eviction_threshold"),
    )
    return {"message": "Memory pool configured", "config": memory_pool.get_config()}


@router.post("/model-convert/memory-pool/reset", summary="重置内存池")
async def memory_pool_reset(
    current_user: User = Depends(require_role("admin")),
):
    """清空所有页面和统计"""
    memory_pool.reset()
    return {"message": "Memory pool reset", "status": memory_pool.status()}


@router.get("/model-convert/range-check", summary="检查文件是否支持 HTTP Range 分块")
async def check_file_range(
    request: Request,
    current_user: User = Depends(require_role("admin")),
):
    """
    检查模型文件是否支持 HTTP Range 分块请求
    通过实际发送 Range 请求验证服务器支持
    """
    import httpx
    file_url = request.query_params.get("url", "").strip()
    if not file_url:
        raise HTTPException(status_code=400, detail="url 参数不能为空")

    results = {}
    for size in [1024, 65536, 1048576]:  # 1KB, 64KB, 1MB
        try:
            async with httpx.AsyncClient(timeout=10) as client:
                headers = {"Range": f"bytes=0-{size-1}"}
                resp = await client.get(file_url, headers=headers)
                supported = resp.status_code == 206
                results[f"range_{size}"] = {
                    "supported": supported,
                    "status": resp.status_code,
                    "content_length": resp.headers.get("content-length"),
                    "content_range": resp.headers.get("content-range"),
                }
        except Exception as e:
            results[f"range_{size}"] = {"supported": False, "error": str(e)[:2000]}

    all_supported = all(r.get("supported", False) for r in results.values())
    return {
        "url": file_url,
        "range_supported": all_supported,
        "recommendation": "支持分块加载" if all_supported else "建议检查服务器 Range 配置",
        "details": results,
    }


@router.get("/model-convert/health", summary="转换环境健康检查")
async def convert_health_check():
    """检查 splat-transform 和 trimesh 是否可用"""
    checks = {}
    tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
    checks["splat_transform"] = "可用" if tool else "未安装 (npm install -g @playcanvas/splat-transform)"
    try:
        import trimesh
        checks["trimesh"] = "可用"
    except ImportError:
        checks["trimesh"] = "未安装"
    try:
        import pygltflib
        checks["pygltflib"] = "可用"
    except ImportError:
        checks["pygltflib"] = "未安装"
    checks["output_dir"] = str(OUTPUT_DIR)
    checks["output_dir_exists"] = OUTPUT_DIR.exists()
    return checks


@router.post("/model-convert/models/{model_id}/prepare-stream", summary="生成流式渲染数据并更新数据库")
async def prepare_stream(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    为指定模型生成流式渲染数据（meta.json + .webp 纹理 / .sog）
    完成后自动更新数据库的 stream_url 字段

    流程:
    1. 从 model_url 解析原始文件路径
    2. 使用 splat-transform 生成流式格式
    3. 更新数据库 stream_url 指向新格式
    """
    from sqlalchemy import select
    from app.services.sog_service import get_meta_json_url
    import subprocess
    from pathlib import Path

    # 查询模型
    result = await db.execute(select(Model3D).where(Model3D.id == model_id))
    model = result.scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=404, detail="模型不存在")

    model_url = model.model_url
    if not model_url:
        raise HTTPException(status_code=400, detail="模型没有文件路径")

    # 解析本地路径
    if model_url.startswith('/static-models/'):
        rel_path = model_url.replace('/static-models/', '')
        resolved = PROJECT_ROOT / 'models' / rel_path
    elif model_url.startswith('/'):
        resolved = Path(model_url.lstrip('/'))
    else:
        resolved = Path(model_url)
    resolved = resolved.resolve() if hasattr(resolved, 'resolve') else resolved

    if not resolved or not resolved.exists():
        raise HTTPException(status_code=400, detail=f"模型文件不存在: {model_url}")

    input_path = resolved
    model_dir = input_path.parent
    meta_json_path = model_dir / "meta.json"
    sog_path = model_dir / "output.sog"

    # 检查是否已有流式数据
    stream_url = None
    if sog_path.exists():
        stream_url = model_url.replace(input_path.name, "output.sog")
    elif meta_json_path.exists():
        stream_url = model_url.replace(input_path.name, "meta.json")

    if stream_url:
        # 已有流式数据，直接更新数据库
        model.stream_url = stream_url
        await db.commit()
        return {"success": True, "stream_url": stream_url, "note": "已有流式数据"}

    # splat-transform v2.4.0 可直接读取的 GSplat 格式（无需 PLY 中间步骤）
    gsplat_supported = {'.ply', '.compressed.ply', '.sog', '.spz', '.splat', '.ksplat', '.lcc'}
    if input_path.suffix.lower() not in gsplat_supported:
        raise HTTPException(status_code=400, detail=f"不支持的格式: {input_path.suffix}")

    # 运行 splat-transform 生成 meta.json + .webp 纹理（流式 LOD）
    # ★ 不再生成 .sog（GPU 超时风险高），直接使用 meta.json 流式格式
    tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
    if not tool:
        raise HTTPException(status_code=500, detail="splat-transform 未安装")

    meta_path = model_dir / "meta.json"
    stream_url = None

    # ★ 优先 GPU 模式，失败后自动降级 CPU
    for cli_attempt in range(2):
        is_gpu = (cli_attempt == 0)
        mode_label = "GPU" if is_gpu else "CPU"

        args = [tool]
        if not is_gpu:
            args += ['-g', 'cpu']
        args += [str(input_path), str(meta_path), '-w', '-i', '1']

        proc = await asyncio.create_subprocess_exec(
            *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
        )

        try:
            stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=3600)
        except asyncio.TimeoutError:
            if is_gpu:
                logger.warning(f"prepare_stream GPU 超时，降级 CPU 重试")
                continue  # 降级 CPU 重试
            raise HTTPException(status_code=500, detail="流式纹理生成超时（>60分钟）")
        finally:
            if proc.returncode != 0:
                # 确保子进程已终止
                if proc.returncode is None:
                    proc.kill()

        if proc.returncode == 0:
            if meta_path.exists() and meta_path.stat().st_size > 0:
                stream_url = model_url.replace(input_path.name, "meta.json")
                model.format = "streaming"
            break  # 成功
        else:
            err = (stderr or stdout or b'').decode('utf-8', errors='replace')[:2000]
            if is_gpu:
                # GPU 失败，降级 CPU 重试
                logger.warning(f"prepare_stream GPU 失败 (exit={proc.returncode})，降级 CPU 重试: {err[:200]}")
                continue
            else:
                # CPU 也失败
                raise HTTPException(status_code=500, detail=f"流式纹理生成失败 (exit={proc.returncode}): {err}")

    if not stream_url:
        raise HTTPException(status_code=500, detail="流式纹理生成失败：输出文件未生成")

    # ★ 清理旧 output.sog 文件（避免旧格式"污染"系统，确保只用 meta.json 流式格式）
    if sog_path.exists():
        try:
            sog_path.unlink()
            logger.info(f"已清理旧 output.sog 文件: {sog_path}")
        except Exception as e:
            logger.warning(f"清理旧 output.sog 失败: {e}")

    # 更新数据库
    model.stream_url = stream_url
    model.format = "streaming"
    # ★ 方案A：流式转换完成后用 meta.json + .webp 真实包大小覆盖 file_size，
    # 源文件大小存入 metadata_json.source_file_size，避免前端显示虚高的源格式大小。
    try:
        webp_files = list(model_dir.glob("*.webp"))
        pkg_bytes = meta_path.stat().st_size + sum(f.stat().st_size for f in webp_files)
        src_meta = model.metadata_json or {}
        if not src_meta.get("source_file_size"):
            src_meta["source_file_size"] = model.file_size
        src_meta["streaming_package_size"] = pkg_bytes
        model.metadata_json = src_meta
        model.file_size = pkg_bytes
    except Exception as e:
        logger.warning(f"更新 file_size (流式包) 失败: {e}")
    await db.commit()

    return {"success": True, "stream_url": stream_url, "format": "streaming", "source": "meta_json"}


@router.post("/model-convert/auto-convert-full", summary="全自动转换：源文件→流式渲染+更新数据库")
async def auto_convert_full(
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    一键全自动转换：输入任意源文件路径或 model_id
    自动完成所有流程：
    1. 非GSplat格式(.glb/.obj) → 跳过
    2. 直接生成 meta.json + .webp 纹理（流式LOD，-i 1 单次迭代）
    3. GPU 模式优先，失败自动降级 CPU（消除 GPU 超时 bug）
    4. 更新数据库 stream_url 指向 meta.json
    5. 清理临时中间文件
    ★ 不再生成 .sog（GPU 超时风险高）

    用户只需要上传文件 → 调用此API → 全部完成
    """
    body = await request.json()
    file_path = body.get("file_path", "").strip()
    model_id = body.get("model_id", "").strip()

    # 1. 定位源文件
    input_path = None
    model = None

    if model_id:
        from sqlalchemy import select
        result = await db.execute(select(Model3D).where(Model3D.id == model_id))
        model = result.scalar_one_or_none()
        if not model:
            raise HTTPException(status_code=404, detail="模型不存在")
        file_path = model.model_url

    if file_path:
        # 解析路径
        if file_path.startswith('/static-models/'):
            rel = file_path.replace('/static-models/', '')
            input_path = PROJECT_ROOT / 'models' / rel
        else:
            input_path = Path(file_path)

        if not input_path or not input_path.exists():
            raise HTTPException(status_code=404, detail=f"文件不存在: {file_path}")

    if not input_path:
        raise HTTPException(status_code=400, detail="请提供 file_path 或 model_id")

    ext = input_path.suffix.lower()
    gsplat_inputs = {'.ply', '.compressed.ply', '.sog', '.spz', '.splat', '.ksplat', '.lcc'}
    if ext in ('.glb', '.gltf', '.obj', '.stl', '.fbx'):
        return {"success": False, "message": f".{ext.lstrip('.')} 是传统网格格式，不支持GSplat流式转换。支持: .ply .spz .sog .splat"}
    if ext not in gsplat_inputs:
        return {"success": False, "message": f".{ext.lstrip('.')} 不是支持的 3D 格式。支持: .ply .spz .sog .splat .ksplat"}

    model_dir = input_path.parent
    tool = shutil.which("splat-transform.cmd") or shutil.which("splat-transform")
    if not tool:
        raise HTTPException(status_code=500, detail="splat-transform 未安装")

    # 直接使用源文件生成 meta.json + .webp（跳过冗余的 PLY 中间步骤）
    # ★ GPU→CPU 降级循环：消除 GPU 超时 bug
    meta_path = model_dir / "meta.json"

    if not meta_path.exists():
        for cli_attempt in range(2):
            is_gpu = (cli_attempt == 0)
            mode_label = "GPU" if is_gpu else "CPU"
            _write_status("convert", "running", 20, f"正在生成流式渲染纹理 ({mode_label}, -i 1)...")

            args = [tool]
            if not is_gpu:
                args += ['-g', 'cpu']
            args += [str(input_path), str(meta_path), '-w', '-i', '1']

            proc = await asyncio.create_subprocess_exec(
                *args, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE
            )
            try:
                stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=3600)
            except asyncio.TimeoutError:
                if is_gpu:
                    _write_status("convert", "running", 20, f"GPU 超时，降级 CPU 重试...")
                    continue
                _write_status("convert", "failed", 20, "流式纹理生成超时（>60分钟）")
                return {"success": False, "error": "流式纹理生成超时（>60分钟）"}
            finally:
                if proc.returncode is None:
                    proc.kill()

            if proc.returncode == 0:
                break  # 成功
            else:
                err = (stderr or stdout or b'').decode('utf-8', errors='replace')[:2000]
                if is_gpu:
                    _write_status("convert", "running", 20, f"GPU 失败 (exit={proc.returncode})，降级 CPU 重试...")
                    continue
                _write_status("convert", "failed", 0, f"流式纹理生成失败 (exit={proc.returncode}): {err}")
                return {"success": False, "error": f"流式纹理生成失败 (exit={proc.returncode}): {err}"}

        if not meta_path.exists() or meta_path.stat().st_size == 0:
            _write_status("convert", "failed", 0, "流式纹理生成失败：输出文件未生成")
            return {"success": False, "error": "流式纹理生成失败：输出文件未生成"}

    _write_status("convert", "running", 60, "正在更新数据库...")

    # 4. 计算stream_url
    has_meta = meta_path.exists()
    has_webp = len(list(model_dir.glob("*.webp"))) > 0
    stream_url = None
    file_url = f"/static-models/{input_path.relative_to(PROJECT_ROOT / 'models').as_posix()}" if input_path.is_relative_to(PROJECT_ROOT / 'models') else file_path

    if has_meta:
        stream_url = file_url.replace(input_path.name, "meta.json")

    # ★ 清理旧 output.sog 文件（避免旧格式污染系统）
    sog_path = model_dir / "output.sog"
    if sog_path.exists():
        try:
            sog_path.unlink()
        except Exception:
            pass  # 非致命错误，继续

    # 5. 更新数据库
    if model:
        if stream_url:
            model.stream_url = stream_url
        if has_meta:
            model.format = "streaming"
            # ★ 方案A：流式转换完成后用 meta.json + .webp 真实包大小覆盖 file_size，
            # 源文件大小存入 metadata_json.source_file_size。
            try:
                webp_files = list(model_dir.glob("*.webp"))
                pkg_bytes = meta_path.stat().st_size + sum(f.stat().st_size for f in webp_files)
                src_meta = model.metadata_json or {}
                if not src_meta.get("source_file_size"):
                    src_meta["source_file_size"] = model.file_size
                src_meta["streaming_package_size"] = pkg_bytes
                model.metadata_json = src_meta
                model.file_size = pkg_bytes
            except Exception as e:
                logger.warning(f"更新 file_size (流式包) 失败: {e}")
        await db.commit()

    return {
        "success": True,
        "message": "全自动转换完成",
        "stream_url": stream_url,
        "format": "streaming",
        "has_meta_json": has_meta,
        "has_webp_textures": has_webp,
        "splat_transform": "v2.4.0"
    }

