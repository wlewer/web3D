"""
3D 生成 API 路由
3D Generation API endpoints
"""
from fastapi import APIRouter, UploadFile, File, Form, HTTPException, BackgroundTasks, Depends, Request
from fastapi.responses import FileResponse
from typing import List, Optional
import uuid
import os
import json
import zipfile
import re
from urllib.parse import unquote
import sys
import asyncio
import shutil
from pathlib import Path
import logging

from app.services.generation.hunyuan3d_service import get_hunyuan3d_service
from app.services.generation.sf3d_service import get_sf3d_service
from app.services.generation.triposr_service import get_triposr_service
from app.services.generation.instantmesh_service import get_instantmesh_service
from app.services.generation.trellis2_service import get_trellis2_service
from app.services.generation.gamba_service import GambaService
from app.services.generation.tongyi3d_cloud_service import Tongyi3DCloudService
from app.models.model import Model3D
from app.models.user import User
from app.dependencies import get_current_user, get_optional_current_user
from app.database import get_db
from app.core.task_store import get_task_store
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

logger = logging.getLogger(__name__)

router = APIRouter(prefix="/generation", tags=["generation"])

# [HONGYANG] 一键自动化流水线路由（独立模块 backend/app/modules/hongyang/pipeline.py，
# 2026-12-08 方案 v2 §8.4；pipeline 对本模块仅函数内延迟导入，无模块级循环依赖）
from app.modules.hongyang.pipeline import pipeline_router as _hy_pipeline_router  # noqa: E402
router.include_router(_hy_pipeline_router)


def _norm_model_key(s: str) -> str:
    """模型标识归一化：URL 解码后只留「字母/数字/下划线/Unicode 文字」。

    历史 bug：旧口径 `[^a-z0-9]` 会清空纯中文名（心脏.glb -> ''），
    而从完整 URL 清洗时又只残留扩展名 'glb' —— 于是 pkeys=['glb']，
    任何 .glb 模型（RobotExpressive 等）都被误判成该档案的动作包。
    用 Unicode-aware 的 `\\w` 保留中文，杜绝空串与「只剩扩展名」两种误匹配。
    """
    return re.sub(r"[^\w]", "", unquote(s or "").lower(), flags=re.UNICODE)

async def _resolve_creator_id(db: AsyncSession, user_id: str | None = None) -> str:
    """优先用当前登录用户；未登录的旧调用回退第一个管理员（没有则第一个用户）"""
    if user_id:
        return user_id
    uid = (await db.execute(
        select(User.id).where(User.role == 'admin').order_by(User.id).limit(1)
    )).scalars().first()
    if not uid:
        uid = (await db.execute(select(User.id).order_by(User.id).limit(1))).scalars().first()
    if not uid:
        raise HTTPException(status_code=500, detail='数据库中没有用户，无法创建模型记录')
    return uid


# 临时存储目录
UPLOAD_DIR = Path("uploads/generation")
UPLOAD_DIR.mkdir(parents=True, exist_ok=True)

# 示例图片目录（项目根 example_images/，经 /app 静态挂载对外暴露）
EXAMPLE_IMAGES_DIR = Path(__file__).resolve().parents[3] / "example_images"
# 允许作为示例图的扩展名（集中管理，避免后续新增格式需改多处）
_EXAMPLE_EXTS = {".jpg", ".jpeg", ".png", ".webp", ".bmp"}

# ★ v2.5 集中常量：所有 OpenSplat 相关路径统一从这里派生
#   之前 models/opensplat、_logs、static-models/opensplat 分散在多处硬编码，
#   一旦路径变更需要改十几个地方。现在统一在一个常量里：
#   - OPENSLAT_DIR：实际磁盘目录（训练产物/P检查点/_work_工作目录都在这里）
#   - OPENSLAT_LOGS_DIR：训练日志目录（<uid>.log 文件）
#   - OPENSLAT_STATIC_PREFIX：URL 前缀（FastAPI /static-models 挂载点）
OPENSLAT_DIR = Path(__file__).resolve().parents[4] / "models" / "opensplat"  # ★ parents[4]=项目根(web3D/)，非 parents[3](backend/)
# ★ v2.40 统一日志真源：OpenSplat 日志/运行时快照/历史任务统一落 backend/logs/opensplat/
#   （2026-08-10 从 models/opensplat/_logs/ 迁移；引用 settings.OPENSLAT_LOGS_DIR 单一常量）
from app.config import settings as _gen_settings
OPENSLAT_LOGS_DIR = Path(_gen_settings.OPENSLAT_LOGS_DIR)
OPENSLAT_STATIC_PREFIX = "/static-models/opensplat"


@router.get("/examples")
async def list_example_images():
    """
    动态列出可生成的示例图片。

    设计要点：
    - 后端读真实目录，前端不再硬编码图片名列表（避免换图/删图后 UI 展示坏图）
    - 目录不存在 / 为空 → 返回空列表，前端用兜底占位，不报错
    - 返回的 url 为相对路径 /app/example_images/xxx，前端经 getEngineBase() 动态拼前缀
    """
    images: List[dict] = []
    if EXAMPLE_IMAGES_DIR.exists():
        for f in sorted(EXAMPLE_IMAGES_DIR.iterdir()):
            if f.is_file() and f.suffix.lower() in _EXAMPLE_EXTS:
                images.append({
                    "name": f.stem,
                    "url": f"/app/example_images/{f.name}",
                })
    return {"images": images, "base": "/app/example_images", "count": len(images)}


@router.post("/upload")
async def upload_and_generate(
    file: UploadFile = File(...),
    enable_texture: bool = False,
    steps: int = 30,
    guidance_scale: float = 7.5,
    seed: int = 1234,
    octree_resolution: int = 256,
    remove_background: bool = True,
    background_tasks: BackgroundTasks = None,
    db: AsyncSession = Depends(get_db),
    current_user: User | None = Depends(get_optional_current_user),
):
    """
    上传图片并生成 3D 模型 (Hunyuan3D)
    
    - 接收 JPG/PNG 图片
    - 提交到 Hunyuan3D 进行推理
    - 返回任务 ID
    """
    # 1. 验证文件类型
    if not file.content_type or not file.content_type.startswith('image/'):
        raise HTTPException(status_code=400, detail="Only image files are allowed")
    
    # 2. 保存图片
    file_ext = file.filename.split('.')[-1] if '.' in file.filename else 'jpg'
    temp_path = UPLOAD_DIR / f"{uuid.uuid4()}.{file_ext}"
    
    try:
        with open(temp_path, 'wb') as buffer:
            content = await file.read()
            buffer.write(content)
        
        logger.info(f"Image saved to: {temp_path}")
        
        # 3. 提交生成任务
        service = get_hunyuan3d_service()
        
        # 根据模式处理
        if service.mode == "cloud":
            # 云端模式：同步等待云端API完成
            logger.info(f"[API] Using cloud mode for generation")
            try:
                result = await service.generate_from_image(
                    image_path=str(temp_path),
                    enable_texture=enable_texture
                )
                
                if result.get('status') == 'completed':
                    # 保存到数据库
                    model = Model3D(
                        name=f"Cloud Model {result['uid'][:8]}",
                        description="Generated by Tencent Hunyuan3D Cloud API",
                        category="other",
                        status="completed",
                        model_url=result['glb_path'],
                        format="glb",
                        file_size=0,  # TODO: 获取实际文件大小
                        created_by=await _resolve_creator_id(db, str(current_user.id) if current_user else None),
                    )
                    db.add(model)
                    await db.commit()
                    await db.refresh(model)
                    
                    return {
                        "uid": result["uid"],
                        "status": "completed",
                        "message": "Cloud generation completed successfully!",
                        "model_id": model.id,
                        "generation_time": result.get('generation_time', 0)
                    }
                else:
                    # 生成失败
                    raise HTTPException(
                        status_code=500,
                        detail=f"Cloud generation failed: {result.get('error', 'Unknown error')}"
                    )
            except HTTPException:
                raise
            except Exception as e:
                logger.error(f"Cloud generation error: {e}", exc_info=True)
                raise HTTPException(status_code=500, detail=f"Cloud generation failed: {str(e)}")
        
        elif service.mode == "mock":
            # Mock模式：跳过健康检查，直接模拟
            logger.info(f"[API] Using mock mode for generation")
            result = await service.generate_from_image(
                image_path=str(temp_path),
                enable_texture=enable_texture
            )
            
            # Mock模式立即返回，前端轮询等待
            if background_tasks:
                background_tasks.add_task(
                    process_generation_result,
                    uid=result["uid"],
                    image_path=str(temp_path),
                    db=db
                )
            
            return {
                "uid": result["uid"],
                "status": "processing",
                "message": "Mock generation started. Will complete in 5 seconds."
            }
        
        else:
            # Local模式或其他模式
            logger.info(f"[API] Using {service.mode} mode for generation")
            result = await service.generate_from_image(
                image_path=str(temp_path),
                enable_texture=enable_texture
            )
            
            # 在后台等待完成并保存
            if background_tasks:
                background_tasks.add_task(
                    process_generation_result,
                    uid=result["uid"],
                    image_path=str(temp_path),
                    db=db
                )
            
            return {
                "uid": result["uid"],
                "status": "processing",
                "message": "Generation started. Use /status/{uid} to check progress."
            }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Generation failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=f"Generation failed: {str(e)}")


@router.get("/status/{uid}")
async def get_generation_status(uid: str):
    """查询生成状态"""
    try:
        # 根据 uid 前缀选择对应的服务
        if uid.startswith("sf3d_"):
            service = get_sf3d_service()
        elif uid.startswith("triposr_"):
            service = get_triposr_service()
        elif uid.startswith("instantmesh_"):
            service = get_instantmesh_service()
        elif uid.startswith("trellis2_"):
            # TRELLIS.2 同步生成，完成后直接返回 completed
            glb_path = Path(f"./uploads/trellis2/{uid}.glb")
            return {
                "status": "completed" if glb_path.exists() else "processing",
                "message": "TRELLIS.2 生成完成" if glb_path.exists() else "正在生成中...",
                "progress": 100 if glb_path.exists() else 50,
            }
        elif uid.startswith("gamba_"):
            # Gamba 同步生成
            output_dir = Path(f"./uploads/gamba/{uid}")
            return {
                "status": "completed" if output_dir.exists() and any(output_dir.glob('*')) else "processing",
                "message": "Gamba 生成完成" if output_dir.exists() else "正在生成中...",
                "progress": 100 if output_dir.exists() else 50,
            }
        elif uid.startswith("tongyi3d_"):
            service = Tongyi3DCloudService(
                api_key=os.getenv('DASHSCOPE_API_KEY', ''),
            )
            status = await service.check_status(uid)
            return status
        else:
            service = get_hunyuan3d_service()
        
        status = await service.check_status(uid)
        return status
    except Exception as e:
        logger.error(f"Status check failed: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.get("/download/{uid}")
async def download_model(uid: str):
    """下载生成的 3D 模型"""
    try:
        # 根据 uid 前缀选择对应的服务
        service = None
        if uid.startswith("sf3d_"):
            service = get_sf3d_service()
        elif uid.startswith("triposr_"):
            service = get_triposr_service()
        elif uid.startswith("instantmesh_"):
            service = get_instantmesh_service()
        elif uid.startswith("trellis2_"):
            # TRELLIS.2 同步生成，直接返回文件
            glb_path = Path(f"./uploads/trellis2/{uid}.glb")
            if not glb_path.exists():
                raise HTTPException(status_code=404, detail="Model file not found")
            return FileResponse(
                str(glb_path),
                media_type="model/gltf-binary",
                filename=f"{uid}.glb",
            )
        elif uid.startswith("gamba_"):
            # Gamba 同步生成，查找输出文件
            output_dir = Path(f"./uploads/gamba/{uid}")
            if not output_dir.exists():
                raise HTTPException(status_code=404, detail="Model file not found")
            # 查找 ply 或 glb 文件
            for ext in ['.ply', '.glb', '.splat']:
                for f in output_dir.glob(f'*{ext}'):
                    if f.is_file():
                        return FileResponse(
                            str(f),
                            media_type="application/octet-stream",
                            filename=f.name,
                        )
            raise HTTPException(status_code=404, detail="Model file not found")
        elif uid.startswith("tongyi3d_"):
            service = Tongyi3DCloudService(
                api_key=os.getenv('DASHSCOPE_API_KEY', ''),
            )
            # 通义3D使用不同的check_status
            status = await service.check_status(uid)
            if status.get("status") != "completed":
                raise HTTPException(status_code=404, detail="Model not ready yet")
            glb_path = status.get("glb_path")
            if not glb_path or not os.path.exists(glb_path):
                raise HTTPException(status_code=404, detail="Model file not found")
            return FileResponse(
                glb_path,
                media_type="model/gltf-binary",
                filename=f"{uid}.glb",
            )
        else:
            # 默认使用 Hunyuan3D
            service = get_hunyuan3d_service()
        
        if service:
            status = await service.check_status(uid)
            if status["status"] != "completed":
                raise HTTPException(status_code=404, detail="Model not ready yet")
            glb_path = status.get("glb_path")
            if not glb_path or not os.path.exists(glb_path):
                raise HTTPException(status_code=404, detail="Model file not found")
            return FileResponse(glb_path, media_type="model/gltf-binary", filename=f"{uid}.glb")
            
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Download failed: {e}")
        raise HTTPException(status_code=500, detail=str(e))


async def process_generation_result(
    uid: str,
    image_path: str,
    db: AsyncSession
):
    """
    后台处理生成结果
    
    1. 等待生成完成
    2. 上传到 OSS（可选）
    3. 保存到数据库
    4. 清理临时文件
    """
    try:
        service = get_hunyuan3d_service()
        
        # 等待完成（最多等待 5 分钟）
        glb_path = await service.wait_for_completion(uid, max_wait_time=300.0)
        
        logger.info(f"Model generated: {glb_path}")
        
        # TODO: 上传到 OSS
        # oss_url = await upload_to_oss(glb_path)
        
        # 保存到数据库
        model = Model3D(
            name=f"AI Generated Model {uid[:8]}",
            description="Generated by Hunyuan3D-2mini",
            category="other",
            status="approved",  # 自动审核通过
            model_url=glb_path,  # 或 OSS URL
            format="glb",
            file_size=os.path.getsize(glb_path) if os.path.exists(glb_path) else 0,
            created_by=await _resolve_creator_id(db),
        )
        
        db.add(model)
        await db.commit()
        await db.refresh(model)
        
        logger.info(f"Model saved to database: {model.id}")
        
        # 清理临时图片
        if os.path.exists(image_path):
            os.remove(image_path)
            logger.info(f"Temporary image removed: {image_path}")
        
    except Exception as e:
        logger.error(f"Failed to process generation result: {e}", exc_info=True)
        # TODO: 更新任务状态为失败


# ==================== OpenSplat 高斯生成（独立验证入口）====================

def _detect_gpu() -> dict:
    """检测本机是否具备可用的 NVIDIA GPU / CUDA 环境。

    返回 {available: bool, backend: str, info: str}。
    - available=True 表示后端有 NVIDIA CUDA 且 docker 能使用 GPU（--gpus all）
    - backend: 'nvidia-cuda' / 'cpu'
    """
    try:
        import shutil as _sh
        import subprocess as _sp2
        nv = _sh.which('nvidia-smi')
        if nv:
            r = _sp2.run([nv, '--query-gpu=name,memory.total', '--format=csv,noheader'],
                         capture_output=True, text=True, timeout=10)
            if r.returncode == 0 and r.stdout.strip():
                gpu_line = r.stdout.strip().splitlines()[0]
                return {'available': True, 'backend': 'nvidia-cuda',
                        'info': gpu_line}
    except Exception as e:
        logger.warning(f"GPU 检测异常: {e}")
    return {'available': False, 'backend': 'cpu', 'info': '未检测到 NVIDIA CUDA GPU（将使用 CPU 训练）'}


@router.get("/opensplat/gpu")
async def opensplat_gpu_capabilities():
    """GPU 能力：一键高清 96 机位/2K 需要 ≥12GB 显存，否则只能走 CPU 48。"""
    gpu = _detect_gpu()
    info = str(gpu.get('info') or '')
    m = re.search(r'(\d+)\s*MiB', info)
    vram_mb = int(m.group(1)) if m else 0
    return {
        'gpu_available': bool(gpu.get('available')),
        'gpu_info': info,
        'gpu_vram_mb': vram_mb,
        'commercial_96_supported': bool(gpu.get('available')) and vram_mb >= 12000,
    }


# Each native CPU run holds ~7GB of the 10GB WSL budget. Two concurrent runs
# thrash memory and measurably degrade convergence (observed 21.9 dB vs 28.4 dB
# for the same recipe), so only one run per machine is allowed.
_CPU_NATIVE_LOCK = asyncio.Lock()


async def _resolve_task_label(import_uid: str, res: int, densify_until: int, iters: int) -> str:
    """规范任务名：{模型名}_{res}d{densify}i{iters}_{MMDD-HHMM}（如 心脏_960d1200i1500_1208-2118）。

    uid 仍是随机唯一键（opensplat_cpu_<hex8>，路径/日志/档案键安全，历史 435 条兼容）；
    label 只是给人看的规范命名——模型名来自 DB 档案（import→session→profile），
    查不到时回退 import_uid 尾段，不伪造。展示层主用 label，uid 作 tooltip/主键。
    """
    slug = ""
    try:
        from urllib.parse import unquote as _unq
        from sqlalchemy import select as _sel
        from app.database import async_session_maker
        from app.models.orbit_capture import OrbitCaptureProfile, OrbitCaptureSession
        async with async_session_maker() as _db:
            row = (await _db.execute(
                _sel(OrbitCaptureProfile)
                .join(OrbitCaptureSession, OrbitCaptureSession.profile_id == OrbitCaptureProfile.id)
                .where(OrbitCaptureSession.import_uid == import_uid)
            )).scalars().first()
            if row is not None and row.model_name:
                slug = _unq(str(row.model_name))
    except Exception as _e:
        logger.warning(f"[OpenSplat/CPU] 任务名模型解析回退（{import_uid}）: {_e}")
    if not slug:
        slug = import_uid.rsplit("_", 1)[-1] if import_uid else "task"
    slug = re.sub(r"\.(glb|gltf|obj|stl|ply|spz|splat|fbx)$", "", slug, flags=re.IGNORECASE)
    slug = re.sub(r'[\\/:*?"<>|\s]+', "_", slug)[:24] or "task"
    _ts = __import__("time").strftime("%m%d-%H%M")
    return f"{slug}_{res}d{densify_until}i{iters}_{_ts}"


@router.post("/opensplat/cpu-native")
async def opensplat_cpu_native(
    import_uid: str = Form(...),
    iters: int = Form(1000),
    res: int = Form(960),
    densify_until: int = Form(800),
    seed: str = Form("auto"),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """CPU 原生训练（WSL 免 Docker）：从已导入的 known-pose 包直接训练。"""
    if res not in (480, 960, 1440, 1920):
        raise HTTPException(status_code=400, detail="res 仅支持 480/960/1440/1920")
    if seed not in ("auto", "hull", "import"):
        raise HTTPException(status_code=400, detail="seed 仅支持 auto/hull/import")
    iters = max(10, min(20000, int(iters)))
    densify_until = max(0, min(int(densify_until or 0), iters))
    _imp_record, _imp_session, _imp_dir = await _owned_import_record(import_uid, current_user, db)

    # ── M3 内存预检（2026-12-08）──────────────────────────────────────────
    # 提交前拦住「必爆」组合，而不是跑到一半卡死（历史：140帧×1500步 在 83 步即顶满 10GB）。
    # 标定见 app/services/train_memory.py（113帧/960/800 预估 9034MB，实测 9032.6MB）。
    try:
        from app.services.train_memory import check_memory_budget, format_reject_message
        _frames = int((getattr(_imp_session, "frame_count", 0) if _imp_session else 0)
                      or (_imp_record or {}).get("frame_count") or 0)
        _limit = 9948
        try:
            from app.services.hardware_audit import get_hardware_audit
            _hw = await asyncio.to_thread(get_hardware_audit)  # 模块级 import asyncio（非 _asyncio）
            _mb = int((_hw.get("wsl") or {}).get("memory_mb") or 0)
            if _mb > 0:
                _limit = _mb
        except Exception:
            pass
        _chk = check_memory_budget(_frames, res, densify_until, _limit, iters=iters)
        if not _chk["ok"]:
            raise HTTPException(status_code=422, detail=format_reject_message(_chk))
        if _chk.get("warn_only"):
            logger.warning(f"[OpenSplat/CPU] {uid} 内存预警（放行）: "
                           f"{_chk['est_upper_mb']:.0f}MB > 预警线 {_chk['budget_mb']:.0f}MB（M7c 口径）")
    except HTTPException:
        raise  # ★ 必须在 except Exception 之前，否则 422 被吞
    except Exception as _me:
        logger.warning(f"[OpenSplat/CPU] 内存预检跳过（不影响提交）: {_me}")

    # Check and acquire back-to-back: any await in between would let two
    # concurrent requests both pass the 409 check and queue duplicate runs.
    if _CPU_NATIVE_LOCK.locked():
        raise HTTPException(status_code=409, detail="已有 CPU 原生训练在运行，请等待完成后再提交（并发会争抢内存并降低成模质量）")
    await _CPU_NATIVE_LOCK.acquire()

    uid = f"opensplat_cpu_{uuid.uuid4().hex[:8]}"
    _label = await _resolve_task_label(import_uid, res, densify_until, iters)
    total_iters = iters
    store = get_task_store()
    started = __import__("time").strftime("%Y-%m-%d %H:%M:%S", __import__("time").localtime())
    try:
        await store.set_task(uid, {
            'status': 'processing', 'progress': 0, 'task_type': 'train',
            'message': f'[OpenSplat/CPU] 原生训练中（{res}p / {iters} 步）…',
            'engine': 'opensplat', 'device': 'cpu-native',
            'total_iters': total_iters, 'import_uid': import_uid,
            'label': _label,
            'created_at': started,
        })
        try:
            from app.services.opensplat_db import upsert_task
            await upsert_task(uid, {
                'status': 'processing', 'progress': 0, 'task_type': 'train',
                'engine': 'opensplat', 'device': 'cpu-native',
                'total_iters': total_iters, 'import_uid': import_uid,
            })
        except Exception as _e:
            logger.warning(f"[OpenSplat/CPU] 初始任务入库失败: {_e}")
    except BaseException:
        _CPU_NATIVE_LOCK.release()
        raise

    async def _run():
        try:
            await _cpu_native_execute(uid, import_uid, iters, res, densify_until, seed)
        finally:
            _CPU_NATIVE_LOCK.release()

    asyncio.create_task(_run())
    return {"uid": uid, "status": "processing", "device": "cpu-native", "label": _label,
            "total_iters": total_iters, "res": res, "densify_until": densify_until}


async def _import_frame_count(import_uid: str) -> int:
    """导入包帧数（M3 预检用）；查不到返回 0（预检跳过，宁放过不误拦）。"""
    try:
        from sqlalchemy import select as _sel
        from app.database import async_session_maker
        from app.models.orbit_capture import OrbitCaptureSession
        async with async_session_maker() as _db:
            row = (await _db.execute(
                _sel(OrbitCaptureSession.frame_count)
                .where(OrbitCaptureSession.import_uid == import_uid)
            )).first()
            return int(row[0] or 0) if row else 0
    except Exception as _e:
        logger.warning(f"[OpenSplat/CPU] 帧数解析失败（{import_uid}）: {_e}")
        return 0


async def _cpu_native_execute(uid: str, import_uid: str, iters: int, res: int,
                              densify_until: int, seed: str,
                              max_frames: int = 0,
                              val_image: str = "") -> None:
    """Run one CPU-native training. Caller must hold _CPU_NATIVE_LOCK. Never raises.

    max_frames>0：帧子采样上限（内存预算降档）。预检与 wrapper 均按该值评估——
    抽样后实际训练帧数 = min(实际, max_frames)，预检必须用同一口径否则误拦。
    """
    store = get_task_store()
    # ── M3 内存预检·队列路径补齐（2026-12-08 R1 审查 F1）──────────────────
    # 直启端点在提交前有预检，但队列 worker 此前裸跑：pipeline 自动加码等内部队列
    # 提交必爆组合时，要到 WSL runner 才 exit 4，用户只看到笼统失败。在此统一拦截。
    try:
        _frames = await _import_frame_count(import_uid)
        if max_frames and max_frames > 0:
            _frames = min(_frames, int(max_frames)) if _frames > 0 else int(max_frames)
        if _frames > 0:
            from app.services.train_memory import check_memory_budget, format_reject_message
            _limit = 9948
            try:
                from app.services.hardware_audit import get_hardware_audit
                _hw = await asyncio.to_thread(get_hardware_audit)
                _mb = int((_hw.get("wsl") or {}).get("memory_mb") or 0)
                if _mb > 0:
                    _limit = _mb
            except Exception:
                pass
            _chk = check_memory_budget(_frames, res, densify_until, _limit, iters=iters)
            if not _chk["ok"]:
                _msg = format_reject_message(_chk)
                logger.warning(f"[OpenSplat/CPU] {uid} 队列内存预检拦截: {_msg}")
                # 预检在日志句柄初始化之前 → 手动补写一行，否则前端日志弹窗
                # 读 OPENSLAT_LOGS_DIR/<uid>.log 会 Failed to fetch（历史僵尸任务同因）。
                # 注意 started 定义在预检之后，此处必须当场取时间，否则 NameError 会被
                # 外层 except 吞掉导致预检拦截失效。
                try:
                    OPENSLAT_LOGS_DIR.mkdir(parents=True, exist_ok=True)
                    _now_ts = __import__("time").strftime("%Y-%m-%d %H:%M:%S", __import__("time").localtime())
                    (OPENSLAT_LOGS_DIR / f"{uid}.log").write_text(
                        f"[{_now_ts}] [OpenSplat/CPU] 队列内存预检拦截: {_msg}\n",
                        encoding="utf-8")
                except Exception as _lwe:
                    logger.warning(f"[OpenSplat/CPU] {uid} 预检日志落盘失败: {_lwe}")
                await store.update_task(uid, {
                    'status': 'failed', 'progress': 0,
                    'message': f'[队列内存预检] {_msg}',
                })
                # ★ 僵尸 processing 修复（2026-12-09 实证）：此分支此前只写内存
                #   TaskStore，不写 opensplat DB → f8619eb4/8b9142b4 在 DB 永远
                #   停留 processing（队列文件已 failed）。预检拦截也必须落库。
                try:
                    from app.services.opensplat_db import upsert_task
                    await upsert_task(uid, {
                        'status': 'failed', 'progress': 0, 'task_type': 'train',
                        'engine': 'opensplat', 'device': 'cpu-native',
                        'import_uid': import_uid, 'error_detail': f'[队列内存预检] {_msg}',
                        'started_at': __import__("time").strftime(
                            "%Y-%m-%d %H:%M:%S", __import__("time").localtime()),
                        'finished_at': __import__("time").strftime(
                            "%Y-%m-%d %H:%M:%S", __import__("time").localtime()),
                    })
                except Exception as _dbe:
                    logger.warning(f"[OpenSplat/CPU] {uid} 预检拦截落库失败: {_dbe}")
                return  # never raises 契约：预检失败按正常失败收尾，worker 会标 failed
            if _chk.get("warn_only"):
                from app.services.train_memory import format_warn_message
                logger.warning(f"[OpenSplat/CPU] {uid} 内存预警（放行）: {format_warn_message(_chk)}")
    except Exception as _pe:
        logger.warning(f"[OpenSplat/CPU] 队列内存预检跳过（不影响执行）: {_pe}")
    started = __import__("time").strftime("%Y-%m-%d %H:%M:%S", __import__("time").localtime())
    out = OPENSLAT_DIR / f"{uid}.ply"
    # ★ 日志落盘（真 bug 修复）：CPU-native 先前只把 stdout 喂 task store，从不写 <uid>.log，
    #   而前端日志弹窗读的是 OPENSLAT_LOGS_DIR/<uid>.log → 必然 "Failed to fetch"，
    #   事后也无法排查（僵尸任务无日志就是这个原因）。这里把同一份 stdout 同步落盘。
    log_path = OPENSLAT_LOGS_DIR / f"{uid}.log"
    _log_fh = None
    try:
        OPENSLAT_LOGS_DIR.mkdir(parents=True, exist_ok=True)
        _log_fh = open(log_path, "w", encoding="utf-8", buffering=1)
        _log_fh.write(
            f"[{started}] [OpenSplat/CPU] start import={import_uid} iters={iters} "
            f"res={res} densify_until={densify_until} seed={seed}\n"
        )
    except Exception as _le:
        logger.warning(f"[OpenSplat/CPU] 日志落盘初始化失败: {_le}")
        _log_fh = None
    def _close_log(reason: str) -> None:
        """幂等关闭日志句柄并写收尾行。

        必须由 finally 调用：后端重启/取消训练时抛的是 asyncio.CancelledError，
        它继承 BaseException，`except Exception` 捕不到 —— 只靠 except 兜底会漏关句柄。
        """
        nonlocal _log_fh
        if _log_fh is None:
            return
        try:
            _log_fh.write(f"[{__import__('time').strftime('%Y-%m-%d %H:%M:%S')}] "
                          f"[OpenSplat/CPU] {reason}\n")
        except Exception:
            pass
        try:
            _log_fh.close()
        except Exception:
            pass
        _log_fh = None

    script = Path(__file__).resolve().parents[4] / "scripts" / "train_cpu_from_import.py"
    try:
        proc = await asyncio.create_subprocess_exec(
            sys.executable, str(script), import_uid,
            "--iters", str(iters), "--res", str(res),
            *(["--densify-until", str(densify_until)] if densify_until else []),
            *(["--seed", seed] if seed and seed != "auto" else []),
            *(["--max-frames", str(int(max_frames))] if max_frames and max_frames > 0 else []),
            *(["--val-image", str(val_image)] if val_image else []),
            "--out", str(out),
            stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.STDOUT,
            cwd=str(script.parents[1]),
        )
        tail = []
        async for raw in proc.stdout:
            line = raw.decode("utf-8", "replace").rstrip()
            tail = (tail + [line])[-20:]
            if _log_fh is not None:
                try:
                    _log_fh.write(line + "\n")
                except Exception:
                    pass
            m = re.search(r"Step\s+(\d+):.*?\[(\d+)%\]", line)
            if m:
                await store.update_task(uid, {
                    'progress': int(m.group(2)),
                    'step_info': f"{m.group(1)}/{iters}",
                })
        rc = await proc.wait()
        _close_log(f"exit rc={rc}")
        if rc != 0:
            raise RuntimeError("\n".join(tail[-6:]) or f"exit {rc}")
        result_url = f"{OPENSLAT_STATIC_PREFIX}/{uid}.ply"
        finished_at = __import__("time").strftime("%Y-%m-%d %H:%M:%S", __import__("time").localtime())
        await store.update_task(uid, {
            'status': 'completed', 'progress': 100, 'result_url': result_url,
            'message': f'[OpenSplat/CPU] 完成：{res}p / {iters} 步'
                       + (f'（帧子采样≤{int(max_frames)}）' if max_frames and max_frames > 0 else ''),
            'started_at': started, 'finished_at': finished_at,
        })
        try:
            from app.services.opensplat_db import upsert_task
            await upsert_task(uid, {
                'status': 'completed', 'progress': 100, 'result_url': result_url,
                'task_type': 'train', 'engine': 'opensplat', 'device': 'cpu-native',
                'import_uid': import_uid, 'started_at': started, 'finished_at': finished_at,
                'log_path': str(log_path),
            })
        except Exception:
            pass
        try:
            from app.core.task_store import save_history_task
            full = dict(await store.get_task(uid) or {})
            full.update({'task_id': uid, 'uid': uid, 'engine': 'opensplat', 'task_type': 'train'})
            save_history_task(full)
        except Exception as _e:
            logger.warning(f"[OpenSplat/CPU] 历史任务持久化失败: {_e}")
        try:
            from app.services.dev_model_history import sync_model_runs_background
            await sync_model_runs_background([uid])
        except Exception as _e:
            logger.warning(f"[OpenSplat/CPU] 履历归档失败: {_e}")
        try:
            from app.services.capture_session import mark_status_external
            await mark_status_external(import_uid, "archived", finish=True)
        except Exception as _e:
            logger.warning(f"[OpenSplat/CPU] 采集会话完成态回写失败: {_e}")
        try:
            from app.services.quality_gate import evaluate_model_uid_external
            await evaluate_model_uid_external(uid)
        except Exception as _e:
            logger.warning(f"[OpenSplat/CPU] 门禁自动评估失败: {_e}")
    except Exception as e:
        _close_log(f"FAILED: {e}")
        await store.update_task(uid, {
            'status': 'failed', 'progress': 0,
            'message': f'[OpenSplat/CPU] 失败: {e}',
        })
        try:
            from app.services.opensplat_db import upsert_task
            await upsert_task(uid, {
                'status': 'failed', 'progress': 0, 'task_type': 'train',
                'engine': 'opensplat', 'device': 'cpu-native',
                'import_uid': import_uid, 'error_detail': str(e),
                'log_path': str(log_path),
            })
        except Exception:
            pass
        try:
            from app.services.capture_session import mark_status_external
            await mark_status_external(import_uid, "failed", finish=True)
        except Exception as _e:
            logger.warning(f"[OpenSplat/CPU] 采集会话失败态回写失败: {_e}")
    finally:
        # 兜底：正常/异常/CancelledError（后端重启）三条路径都保证日志句柄关闭且留收尾行
        _close_log("aborted (cancelled or shutdown)")


# ── 排队训练：多动作包一键串行（并发会争抢 WSL 内存，必须单飞）──
_CPU_QUEUE: "asyncio.Queue | None" = None
_CPU_QUEUE_WORKER: "asyncio.Task | None" = None
_CPU_QUEUE_STATE: dict[str, dict] = {}
_QUEUE_FILE = OPENSLAT_DIR / "_cpu_queue.json"
_MAX_QUEUE = 20


def _cpu_queue() -> "asyncio.Queue":
    global _CPU_QUEUE
    if _CPU_QUEUE is None:
        _CPU_QUEUE = asyncio.Queue()
    return _CPU_QUEUE


def _save_queue() -> None:
    try:
        _QUEUE_FILE.write_text(json.dumps(list(_CPU_QUEUE_STATE.values()), ensure_ascii=False, indent=1), encoding="utf-8")
    except Exception as e:
        logger.warning(f"[OpenSplat/CPU/队列] 落盘失败: {e}")


def _load_queue() -> None:
    if not _QUEUE_FILE.is_file():
        return
    try:
        rows = json.loads(_QUEUE_FILE.read_text(encoding="utf-8"))
        for it in (rows if isinstance(rows, list) else []):
            uid = str(it.get("uid") or "")
            if uid and uid not in _CPU_QUEUE_STATE:
                _CPU_QUEUE_STATE[uid] = it
    except Exception as e:
        logger.warning(f"[OpenSplat/CPU/队列] 读取落盘失败: {e}")


def _ensure_queue_worker() -> None:
    global _CPU_QUEUE_WORKER
    if _CPU_QUEUE_WORKER is None or _CPU_QUEUE_WORKER.done():
        _CPU_QUEUE_WORKER = asyncio.create_task(_cpu_queue_worker())


async def resume_cpu_queue() -> None:
    """启动恢复：running→queued（崩溃残留），重新入队并拉起串行 worker。"""
    # ★ 孤儿训练进程清场（2026-12-09 雪中送炭）：resume 仅后端启动时调用一次，
    #   此刻不可能有合法训练在跑。若上一实例训练中途死亡，WSL VM 里的 openSplat
    #   会继续存活占 ~10GB 内存，新训练再入 VM = 双 openSplat = OOM 双杀。
    #   （proc_guard 模块缺失、孤儿清理未启用是已知缺口，此处补 WSL 侧兜底。）
    #   注意：Windows 侧 wrapper 会因 wsl 退出码非零自然退出，无需额外杀进程。
    #   [HONGYANG] 环境开关：WEB3D_DISABLE_WSL_CLEANUP=1 或标记文件 backend/.wsl-cleanup-off
    #   存在时跳过（沙箱/安全中心拦截 wsl.exe 会连带杀死整个后端进程树，此时必须跳过）。
    _wsl_cleanup_off = (
        os.environ.get("WEB3D_DISABLE_WSL_CLEANUP") == "1"
        or (Path(__file__).resolve().parents[2] / ".wsl-cleanup-off").exists()
    )
    if _wsl_cleanup_off:
        logger.info("[OpenSplat/CPU/队列] 孤儿 WSL 清理已按开关跳过")
    else:
        try:
            import subprocess as _sp
            _sp.run(["wsl.exe", "-d", "Ubuntu-24.04", "-e", "bash", "-lc",
                     "pkill -f -i opensplat 2>/dev/null; pkill -f native_cpu_train 2>/dev/null; true"],
                    capture_output=True, timeout=30)
            logger.info("[OpenSplat/CPU/队列] 启动清场：孤儿 WSL 训练进程已回收（若有）")
        except Exception as _e:
            logger.warning(f"[OpenSplat/CPU/队列] 孤儿 WSL 清理跳过: {_e}")
    _load_queue()
    q = _cpu_queue()
    pending = []
    for st in _CPU_QUEUE_STATE.values():
        if st.get("state") == "running":
            st["state"] = "queued"
            st.pop("started_at", None)
        if st.get("state") == "queued":
            pending.append(st)
    if pending:
        _save_queue()
        for st in pending:
            await q.put({k: st[k] for k in ("uid", "import_uid", "iters", "res",
                                            "densify_until", "seed", "label",
                                            "max_frames", "val_image")
                         if k in st})
        _ensure_queue_worker()
        logger.info(f"[OpenSplat/CPU/队列] 启动恢复 {len(pending)} 个待训练动作包")



async def _auto_retry_if_needed(uid: str, import_uid: str, iters: int, res: int,
                                densify_until: int, seed: str) -> None:
    """单时刻 QA 不达标时自动补一次 1500/1200（只一次，已有高步数成品则不再排）。"""
    try:
        from sqlalchemy import select as _sel
        from app.database import async_session_maker
        from app.models.dev_knowledge import DevModelRun
        from app.services.moment_quality import assess_moment_quality, rig_cams_from_meta, should_auto_retry
        import statistics as _st
        async with async_session_maker() as db:
            runs = (await db.execute(
                _sel(DevModelRun).where(
                    DevModelRun.import_uid == import_uid,
                    DevModelRun.status == "completed",
                )
            )).scalars().all()
            best = None
            higher = False
            for r in runs:
                snap = r.snapshot_json or {}
                if isinstance(snap, str):
                    try:
                        snap = json.loads(snap)
                    except Exception:
                        snap = {}
                step = int(((snap or {}).get("params") or {}).get("final_step") or 0)
                if step >= 1500 and (OPENSLAT_DIR / f"{r.uid}.ply").is_file():
                    higher = True
                key = (step, str(r.finished_at or r.created_at or ""))
                if best is None or key > best[0]:
                    best = (key, r)
            if best is None:
                return
            # 必须评估“刚完成的这个 uid”，不能拿历史更高步数的最佳 run 代替
            r = next((x for x in runs if x.uid == uid), best[1])
            meta = {}
            mp = OPENSLAT_DIR / f"{r.uid}.meta.json"
            if mp.is_file():
                try:
                    meta = json.loads(mp.read_text(encoding="utf-8"))
                except Exception:
                    meta = {}
            hold = meta.get("holdout_eval") or {}
            quality = meta.get("quality") or {}
            family = r.family_key or ""
            fam_runs = (await db.execute(
                _sel(DevModelRun).where(
                    DevModelRun.family_key == family,
                    DevModelRun.status == "completed",
                )
            )).scalars().all()
            pts = [int(x.gaussians) for x in fam_runs if x.gaussians]
            fam_median = float(_st.median(pts)) if len(pts) >= 3 else None
            qa = assess_moment_quality(
                psnr=hold.get("psnr"), ssim=hold.get("ssim"),
                gaussians=r.gaussians, rel_outliers=quality.get("rel_outliers"),
                family_median_points=fam_median,
                rig_cams=rig_cams_from_meta(meta),
            )
            if not should_auto_retry(qa.get("verdict"), iters, densify_until, higher):
                return
            created = await _enqueue_cpu_imports([import_uid], max(1500, iters), res, max(1200, densify_until), seed or "auto")
            if created:
                logger.info(f"[OpenSplat/CPU/队列] QA {qa.get('verdict')}，自动重训 {import_uid} → 1500/1200")
    except Exception as e:
        logger.warning(f"[OpenSplat/CPU/队列] 自动重训检查失败 {uid}: {e}")


async def _cpu_queue_worker() -> None:
    from app.services.opensplat_db import upsert_task
    q = _cpu_queue()
    while True:
        item = await q.get()
        uid = item["uid"]
        st = _CPU_QUEUE_STATE.setdefault(uid, {})
        st.update({"state": "waiting"})
        _save_queue()
        try:
            try:
                # 有别的训练在跑时排队等待；超时说明可能卡死，标记失败而不是无限挂起
                await asyncio.wait_for(_CPU_NATIVE_LOCK.acquire(), timeout=1800)
            except asyncio.TimeoutError:
                raise RuntimeError("等待训练锁超时（可能有训练卡死占用）")
            st.update({"state": "running",
                       "started_at": __import__("time").strftime("%Y-%m-%d %H:%M:%S", __import__("time").localtime())})
            _save_queue()
            try:
                store = get_task_store()
                _msg = f'[OpenSplat/CPU/队列] 排队训练中（{item["res"]}p / {item["iters"]} 步）…'
                await store.set_task(uid, {
                    'status': 'processing', 'progress': 0, 'task_type': 'train',
                    'message': _msg,
                    'engine': 'opensplat', 'device': 'cpu-native',
                    'total_iters': item["iters"], 'import_uid': item["import_uid"],
                    **({'label': item['label']} if item.get('label') else {}),
                })
                try:
                    await upsert_task(uid, {
                        'status': 'processing', 'progress': 0, 'task_type': 'train',
                        'message': _msg,
                        'engine': 'opensplat', 'device': 'cpu-native',
                        'total_iters': item["iters"], 'import_uid': item["import_uid"],
                    })
                except Exception:
                    pass
                await _cpu_native_execute(uid, item["import_uid"], item["iters"],
                                          item["res"], item["densify_until"], item["seed"],
                                          max_frames=int(item.get("max_frames") or 0),
                                          val_image=str(item.get("val_image") or ""))
            finally:
                _CPU_NATIVE_LOCK.release()
            cur = await get_task_store().get_task(uid) or {}
            st["state"] = "completed" if cur.get("status") == "completed" else "failed"
            st["message"] = cur.get("message")
            if st["state"] == "completed":
                await _auto_retry_if_needed(uid, item["import_uid"], item["iters"], item["res"],
                                            item["densify_until"], item.get("seed", "auto"))
        except Exception as e:
            st["state"] = "failed"
            st["message"] = str(e)[:300]
        finally:
            st["finished_at"] = __import__("time").strftime("%Y-%m-%d %H:%M:%S", __import__("time").localtime())
            _save_queue()
            q.task_done()


async def cpu_queue_supervisor(interval: int = 300) -> None:
    """队列巡检：每 5 分钟确认有排队项时 worker 存活（后端常驻时防 worker 意外退出）。"""
    while True:
        await asyncio.sleep(interval)
        try:
            if not _CPU_QUEUE_STATE:
                _load_queue()
            if any(i.get("state") == "queued" for i in _CPU_QUEUE_STATE.values()):
                _ensure_queue_worker()
        except Exception as e:
            logger.warning(f"[OpenSplat/CPU/队列] 巡检失败: {e}")


async def _enqueue_cpu_imports(imports: list[str], iters: int, res: int,
                               densify_until: int, seed: str,
                               max_frames: int = 0,
                               val_image: str = "") -> list[dict]:
    q = _cpu_queue()
    created = []
    now = __import__("time").strftime("%Y-%m-%d %H:%M:%S", __import__("time").localtime())
    busy = {str(x.get("import_uid")) for x in _CPU_QUEUE_STATE.values()
            if x.get("state") in ("queued", "waiting", "running")}
    for imp in imports:
        # ★ 二次防线（同步原子）：首次 busy 检查后 label 解析有 await 窗口，并发请求
        #   可能在窗口内双双通过检查。此检查与占位写入之间无 await，事件循环内原子。
        if any(str(x.get("import_uid")) == imp and x.get("state") in ("queued", "waiting", "running")
               for x in _CPU_QUEUE_STATE.values()):
            continue
        uid = f"opensplat_cpu_{uuid.uuid4().hex[:8]}"
        _CPU_QUEUE_STATE[uid] = {
            "uid": uid, "import_uid": imp, "state": "queued", "created_at": now,
            "iters": iters, "res": res, "densify_until": densify_until, "seed": seed,
            **({"max_frames": int(max_frames)} if max_frames and max_frames > 0 else {}),
            **({"val_image": str(val_image)} if val_image else {}),
        }
        _label = await _resolve_task_label(imp, res, densify_until, iters)
        _CPU_QUEUE_STATE[uid]["label"] = _label
        await q.put({"uid": uid, "import_uid": imp, "iters": iters, "res": res,
                     "densify_until": densify_until, "seed": seed, "label": _label,
                     "max_frames": int(max_frames or 0),
                     "val_image": str(val_image or "")})
        created.append(dict(_CPU_QUEUE_STATE[uid]))
    _save_queue()
    _ensure_queue_worker()
    return created


@router.post("/opensplat/cpu-native/queue")
async def opensplat_cpu_native_queue(
    import_uids: str = Form(...),
    iters: int = Form(1000),
    res: int = Form(960),
    densify_until: int = Form(800),
    seed: str = Form("auto"),
    val_image: str = Form(""),
    max_frames: int = Form(0),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """多动作包排队训练：按提交顺序串行执行（同一个单飞锁，不会并发抢内存）。"""
    if res not in (480, 960, 1440, 1920):
        raise HTTPException(status_code=400, detail="res 仅支持 480/960/1440/1920")
    if seed not in ("auto", "hull", "import"):
        raise HTTPException(status_code=400, detail="seed 仅支持 auto/hull/import")
    iters = max(10, min(20000, int(iters)))
    densify_until = max(0, min(int(densify_until or 0), iters))
    # val_image：仅接受安全文件名（A/B 评估实验用）；空 = wrapper 默认选帧逻辑
    val_image = (val_image or "").strip()
    if val_image and (not re.fullmatch(r"[\w\-.]+", val_image) or "/" in val_image or "\\" in val_image):
        raise HTTPException(status_code=400, detail="val_image 仅支持纯文件名")
    raw = [s.strip() for s in re.split(r"[,\s]+", import_uids or "") if s.strip()]
    uniq = list(dict.fromkeys(raw))
    if not uniq:
        raise HTTPException(status_code=400, detail="请提供至少一个导入包")
    if len(uniq) > _MAX_QUEUE:
        raise HTTPException(status_code=400, detail=f"单次最多排队 {_MAX_QUEUE} 个动作包")
    for imp in uniq:
        await _owned_import_record(imp, current_user, db)
    created = await _enqueue_cpu_imports(uniq, iters, res, densify_until, seed,
                                         max_frames=max(0, int(max_frames or 0)),
                                         val_image=val_image)
    return {"count": len(created), "items": created}


@router.post("/opensplat/cpu-native/queue/by-profile")
async def opensplat_cpu_native_queue_by_profile(
    profile_id: str = Form(""),
    model_key: str = Form(""),
    iters: int = Form(0),
    res: int = Form(960),
    densify_until: int = Form(800),
    seed: str = Form("auto"),
    only_missing: bool = Form(True),
    version: str = Form(""),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """按录制档案一键排队：未训练补齐 + 质检不达标重训，已达标跳过。"""
    from app.models.orbit_capture import OrbitCaptureProfile, OrbitCaptureSession
    from sqlalchemy import select as _select
    if res not in (480, 960, 1440, 1920):
        raise HTTPException(status_code=400, detail="res 仅支持 480/960/1440/1920")
    if seed not in ("auto", "hull", "import"):
        raise HTTPException(status_code=400, detail="seed 仅支持 auto/hull/import")
    auto_iters = int(iters or 0) <= 0
    if not auto_iters:
        iters = max(10, min(20000, int(iters)))
    # 0 = 自动：24v 用 1000（预览），48v 用 1500（交付）
    densify_until = max(0, min(int(densify_until or 0), iters if not auto_iters else 20000))
    prof = await db.get(OrbitCaptureProfile, profile_id) if profile_id else None
    if profile_id and prof is None:
        raise HTTPException(status_code=404, detail="录制档案不存在")
    if prof is not None and prof.created_by != str(current_user.id) and getattr(current_user, "role", "") != "admin":
        raise HTTPException(status_code=404, detail="录制档案不存在")

    _norm = _norm_model_key
    pkeys = []
    if prof is not None:
        pkeys = [
            _norm(prof.model_key.split("/")[-1].rsplit(".", 1)[0]),
            _norm(prof.model_name or ""),
        ]
    if model_key:
        pkeys.append(_norm(model_key.split("/")[-1].rsplit(".", 1)[0]))
    pkeys = [k for k in dict.fromkeys(pkeys) if len(k) >= 3]
    if not pkeys:
        raise HTTPException(status_code=400, detail="档案缺少模型标识，无法定位动作包")

    rows = (await db.execute(
        _select(OrbitCaptureSession).where(OrbitCaptureSession.status.in_(("imported", "archived")))
    )).scalars().all()
    from app.services.moment_quality import assess_moment_quality, rig_cams_from_meta
    import statistics as _stats2
    _fam_median_cache: dict[str, float | None] = {}
    targets: list[tuple[str, int, int]] = []
    skipped = 0
    queued_untrained = 0
    queued_retrain = 0
    version_filter = (version or "").strip()
    for s in rows:
        if getattr(current_user, "role", "") != "admin" and str(getattr(s, "created_by", "") or "") != str(current_user.id):
            continue
        matched = bool(profile_id and s.profile_id == profile_id)
        if not matched:
            sk = _norm(s.model_key) or _norm(s.family_key)
            matched = bool(sk and any(k in sk or sk in k for k in pkeys))
        if not matched:
            continue
        _mj = getattr(s, "manifest_json", None) or {}
        if isinstance(_mj, str):
            try:
                _mj = json.loads(_mj)
            except Exception:
                _mj = {}
        if version_filter and version_filter != "全部" and str((_mj or {}).get("version") or "未标注") != version_filter:
            continue
        per_iters = iters if not auto_iters else (1500 if int(s.frame_count or 0) >= 48 else 1000)
        from app.models.dev_knowledge import DevModelRun
        done = (await db.execute(
            _select(DevModelRun).where(
                DevModelRun.import_uid == s.import_uid,
                DevModelRun.status == "completed",
            )
        )).scalars().all()
        best = None
        for r in done:
            snap = r.snapshot_json or {}
            step = int((snap.get("params") or {}).get("final_step") or 0)
            key = (step, str(r.finished_at or r.created_at or ""))
            if best is None or key > best[0]:
                best = (key, r)
        if best is None or not (OPENSLAT_DIR / f"{best[1].uid}.ply").is_file():
            if only_missing:
                targets.append((s.import_uid, per_iters, densify_until))
                queued_untrained += 1
            continue
        if not only_missing:
            targets.append((s.import_uid, per_iters, densify_until))
            continue
        r = best[1]
        meta = {}
        mp = OPENSLAT_DIR / f"{r.uid}.meta.json"
        if mp.is_file():
            try:
                meta = json.loads(mp.read_text(encoding="utf-8"))
            except Exception:
                meta = {}
        hold = meta.get("holdout_eval") or {}
        quality = meta.get("quality") or {}
        _fam = s.family_key or ""
        if _fam not in _fam_median_cache:
            _fam_runs = (await db.execute(
                _select(DevModelRun).where(
                    DevModelRun.family_key == _fam,
                    DevModelRun.status == "completed",
                )
            )).scalars().all()
            _pts = [int(x.gaussians) for x in _fam_runs if x.gaussians]
            _fam_median_cache[_fam] = float(_stats2.median(_pts)) if len(_pts) >= 3 else None
        qa = assess_moment_quality(
            psnr=hold.get("psnr"), ssim=hold.get("ssim"),
            gaussians=r.gaussians, rel_outliers=quality.get("rel_outliers"),
            family_median_points=_fam_median_cache.get(_fam),
            rig_cams=rig_cams_from_meta(meta),
        )
        if qa.get("verdict") == "pass":
            skipped += 1
            continue
        # 未达标/需重训：用更足的步数与 densify 重训
        retrain_iters = max(1500, per_iters)
        targets.append((s.import_uid, retrain_iters, max(1200, densify_until)))
        queued_retrain += 1
    uniq: list[tuple[str, int, int]] = []
    seen: set[str] = set()
    for uid, it, dens in targets:
        if uid and uid not in seen:
            seen.add(uid)
            uniq.append((uid, it, dens))
    targets = uniq
    if not targets:
        return {"count": 0, "skipped_trained": skipped, "all_pass": skipped > 0,
                "queued_untrained": 0, "queued_retrain": 0, "import_uids": [], "items": []}
    if len(targets) > _MAX_QUEUE:
        raise HTTPException(status_code=400, detail=f"单次最多排队 {_MAX_QUEUE} 个动作包")
    for imp, _, _ in targets:
        await _owned_import_record(imp, current_user, db)
    created = []
    for imp, per_iters, dens in targets:
        created.extend(await _enqueue_cpu_imports([imp], per_iters, res, dens, seed))
    return {"count": len(created), "skipped_trained": skipped,
            "queued_untrained": queued_untrained, "queued_retrain": queued_retrain,
            "import_uids": [t[0] for t in targets], "items": created}


@router.get("/opensplat/hardware-audit")
async def opensplat_hardware_audit(force: bool = False,
                                   current_user: User = Depends(get_current_user)):
    """一键配置审计：真实 CPU/GPU/内存/WSL/磁盘 + 推荐训练档。"""
    import asyncio as _asyncio
    from app.services.hardware_audit import get_hardware_audit
    return await _asyncio.to_thread(get_hardware_audit, bool(force))


@router.get("/opensplat/cpu-native/queue/status")
async def opensplat_cpu_native_queue_status(current_user: User = Depends(get_current_user)):
    if not _CPU_QUEUE_STATE:
        _load_queue()
    if any(i.get("state") == "queued" for i in _CPU_QUEUE_STATE.values()):
        _ensure_queue_worker()
    items = list(_CPU_QUEUE_STATE.values())
    return {
        "queued": sum(1 for i in items if i.get("state") == "queued"),
        "running": sum(1 for i in items if i.get("state") == "running"),
        "items": items[-50:],
    }


@router.post("/opensplat/cpu-native/queue/remove")
async def opensplat_cpu_native_queue_remove(
    uids: str = Form(...),
    keep_uids: str = Form(""),
    current_user: User = Depends(get_current_user),
):
    """从队列移除未开始的任务（queued 才可删；running 保护不删）。

    动机：full-auto 按档案全量排队，重复录制的同族包一次排队几十个无法逐个取消。
    uids=要删的逗号分隔列表；或 keep_uids=反向白名单（删其余全部 queued）。
    """
    if not _CPU_QUEUE_STATE:
        _load_queue()
    drop = {s.strip() for s in re.split(r"[,\s]+", uids or "") if s.strip()}
    keep = {s.strip() for s in re.split(r"[,\s]+", keep_uids or "") if s.strip()}
    removed = []
    for uid, st in list(_CPU_QUEUE_STATE.items()):
        if st.get("state") not in ("queued", "waiting"):
            continue  # running/终态保护
        if (drop and uid in drop) or (keep and uid not in keep):
            _CPU_QUEUE_STATE.pop(uid, None)
            removed.append(uid)
    _save_queue()
    return {"removed": removed, "count": len(removed)}


@router.get("/opensplat/calibration")
async def opensplat_calibration(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """历史校准：把训练/采集记录汇总成可复用系数（视角、点数、距离、4D 阵列）。

    只返回统计值；样本不足时给 null，前端回退公式默认值。
    """
    from sqlalchemy import select as _select
    from app.models.dev_knowledge import DevModelRun
    from app.models.orbit_capture import OrbitCaptureSession, OrbitCaptureProfile
    from app.services.capture_calibration import (
        POINT_BUCKETS, VIEW_BUCKETS, four_d_sample_of, median_radius_scale, recommend_min_views, summarize_complexity, summarize_qa_profile, summarize_runs,
    )

    runs = (await db.execute(
        _select(DevModelRun).where(
            DevModelRun.status == "completed",
            DevModelRun.created_by.in_((str(current_user.id), "")),
        )
    )).scalars().all()
    view_rows: list[dict] = []
    point_rows: list[dict] = []
    for r in runs:
        snap = r.snapshot_json or {}
        if isinstance(snap, str):
            try:
                snap = json.loads(snap)
            except Exception:
                snap = {}
        hold = (snap or {}).get("holdout_eval") or {}
        if hold.get("psnr") is None:
            continue
        imgs = int(((snap or {}).get("data") or {}).get("image_count") or 0)
        q = (snap or {}).get("quality") or {}
        row = {"imgs": imgs, "psnr": hold.get("psnr"), "ssim": hold.get("ssim"),
               "ms_ssim": hold.get("ms_ssim"),
               "points": q.get("vertices"), "import_uid": r.import_uid,
               "family": r.family_key,
               "iters": int(((snap or {}).get("params") or {}).get("final_step") or 0) or None,
               "dur": r.duration_sec}
        view_rows.append(row)
        if imgs == 24 and q.get("vertices"):
            point_rows.append(row)

    sessions = (await db.execute(
        _select(OrbitCaptureSession).where(
            OrbitCaptureSession.created_by == str(current_user.id)
        )
    )).scalars().all()
    scales: list[float] = []
    four_d: list[dict] = []
    qa_frames_all: list[dict] = []
    qa_sessions = 0
    # 4D 档案快照：高合格率（>=90%）的虚拍配置同样可提炼机位/层数
    profiles = (await db.execute(
        _select(OrbitCaptureProfile).where(
            OrbitCaptureProfile.deleted_at.is_(None),
            OrbitCaptureProfile.created_by == str(current_user.id),
        )
    )).scalars().all()
    for p in profiles:
        if float(p.pass_rate or 0) < 0.9:
            continue
        try:
            snap = json.loads(p.snapshot or "{}") if isinstance(p.snapshot, str) else (p.snapshot or {})
            summ = json.loads(p.summary or "{}") if isinstance(p.summary, str) else (p.summary or {})
        except Exception:
            continue
        rec = (snap or {}).get("rec") or {}
        rig = rec.get("rig") or (snap or {}).get("rig") or {}
        mode = (snap or {}).get("recMode") or (summ or {}).get("mode")
        if mode == "4dgs" and rig.get("cameraCount") and rig.get("tierCount"):
            four_d.append({"cams": rig.get("cameraCount"), "tiers": rig.get("tierCount"),
                           "fps": rig.get("timelineFps")})
    for s in sessions:
        mj = s.manifest_json or {}
        if isinstance(mj, str):
            try:
                mj = json.loads(mj)
            except Exception:
                mj = {}
        if not isinstance(mj, dict):
            continue
        cap = mj.get("capture") or {}
        is4d = str(mj.get("dataset_type")) == "4dgs_multicam"
        cover_min = 0.03 if is4d else 0.015
        qa_frames = [x for x in (cap.get("qa_frames") or []) if isinstance(x, dict)]
        for x in qa_frames:
            x.setdefault("cover_min", cover_min)
        qa_frames_all.extend(qa_frames)
        if qa_frames:
            qa_sessions += 1
        tr = cap.get("trajectory") or {}
        if tr.get("radiusScale"):
            scales.append(float(tr["radiusScale"]))
        sample4d = four_d_sample_of(mj)
        if sample4d:
            four_d.append(sample4d)
    views = summarize_runs(view_rows, "imgs", VIEW_BUCKETS)
    points = summarize_runs(point_rows, "points", POINT_BUCKETS)
    radius = median_radius_scale(scales)
    # CPU 配方：按 视角×步数 分组，展示中位质量/耗时；不把难例重训样本当因果
    cpu_groups = []
    import statistics as _st
    for imgs in (24, 48):
        for it in (1000, 1500, 2000):
            vals = [x for x in view_rows if x.get("imgs") == imgs and x.get("iters") == it]
            if len(vals) < 3:
                continue
            ps = [x["psnr"] for x in vals if isinstance(x.get("psnr"), (int, float))]
            ss = [x["ssim"] for x in vals if isinstance(x.get("ssim"), (int, float))]
            ms = [x["ms_ssim"] for x in vals if isinstance(x.get("ms_ssim"), (int, float))]
            ds = [x["dur"] for x in vals if isinstance(x.get("dur"), (int, float))]
            gp = [x["points"] for x in vals if isinstance(x.get("points"), (int, float))]
            cpu_groups.append({
                "imgs": imgs, "iters": it, "n": len(vals),
                "psnr_median": round(float(_st.median(ps)), 2) if ps else None,
                "ssim_median": round(float(_st.median(ss)), 4) if ss else None,
                "ms_ssim_median": round(float(_st.median(ms)), 4) if ms else None,
                "dur_sec_median": round(float(_st.median(ds)), 0) if ds else None,
                "points_median": round(float(_st.median(gp)), 0) if gp else None,
            })
    f4_cams = [x["cams"] for x in four_d if isinstance(x.get("cams"), (int, float))]
    f4_tiers = [x["tiers"] for x in four_d if isinstance(x.get("tiers"), (int, float))]
    f4_fps = [x["fps"] for x in four_d if isinstance(x.get("fps"), (int, float))]
    shapes: dict[str, dict] = {}
    for _s in sessions:
        _mj = _s.manifest_json or {}
        if isinstance(_mj, str):
            try:
                _mj = json.loads(_mj)
            except Exception:
                _mj = {}
        _cap = (_mj or {}).get("capture") or {}
        _kind = str(_cap.get("shape_kind") or "")
        if _kind:
            it = shapes.setdefault(_kind, {"kind": _kind, "n": 0, "radius_scales": []})
            it["n"] += 1
            _rs = ((_cap.get("trajectory") or {}).get("radiusScale"))
            if isinstance(_rs, (int, float)):
                it["radius_scales"].append(float(_rs))
    # 复杂度分组：只用带 model_stats 的采集会话并联该 import 的最佳 PSNR
    best_by_import: dict[str, dict] = {}
    for _x in view_rows:
        _imp = _x.get("import_uid")
        if _imp and (_imp not in best_by_import or (_x.get("psnr") or 0) > (best_by_import[_imp].get("psnr") or 0)):
            best_by_import[_imp] = _x
    comp_rows: list[dict] = []
    for _s in sessions:
        _mj = _s.manifest_json or {}
        if isinstance(_mj, str):
            try:
                _mj = json.loads(_mj)
            except Exception:
                _mj = {}
        _stats = ((_mj or {}).get("capture") or {}).get("model_stats") or {}
        _run = best_by_import.get(_s.import_uid)
        if isinstance(_stats.get("triangles"), (int, float)) and _run and _run.get("psnr") is not None:
            comp_rows.append({"triangles": _stats["triangles"], "psnr": _run["psnr"], "points": _run.get("points")})
    complexity = summarize_complexity(comp_rows)
    qa_profile = summarize_qa_profile(qa_frames_all)
    qa_profile["sessions"] = qa_sessions
    shape_rows = [{
        "kind": v["kind"], "n": v["n"],
        "radius_scale_median": round(float(__import__("statistics").median(v["radius_scales"])), 2) if v["radius_scales"] else None,
        "sufficient": v["n"] >= 3,
    } for v in shapes.values()]
    return {
        "generated_at": __import__("datetime").datetime.utcnow().isoformat() + "Z",
        "sufficiency": {
            "views": {"observed": len(view_rows), "sufficient": len(view_rows) >= 20},
            "radius": {"observed": len(scales), "sufficient": len(scales) >= 3},
            "four_d": {"observed": len(four_d), "sufficient": len(four_d) >= 3},
            "complexity": complexity,
            "qa_profile": {"observed": qa_profile["frames"], "sufficient": qa_profile["sufficient"]},
            "shapes": shape_rows,
        },
        "samples": {"runs_with_holdout": len(view_rows), "point_samples": len(point_rows),
                    "radius_samples": len(scales), "four_d_t1": len(four_d)},
        "views": views,
        "points": points,
        "radius_scale": radius,
        "four_d": {
            "cams": round(float(__import__("statistics").median(f4_cams)), 0) if f4_cams else None,
            "tiers": round(float(__import__("statistics").median(f4_tiers)), 0) if f4_tiers else None,
            "fps": round(float(__import__("statistics").median(f4_fps)), 0) if f4_fps else None,
            "samples": len(four_d),
        },
        "cpu": cpu_groups,
        "complexity": complexity,
        "qa_profile": qa_profile,
        "recommended": {
            "min_views": recommend_min_views(views),
            "min_points": None,
            "min_points_ratio": 0.75,
            "radius_scale": radius,
        },
        "recommended_cpu": {
            "default_iters_24": 1000, "default_iters_48": 1500,
            "retry_iters": 1500, "retry_densify": 1200,
            "res": 960, "densify": 800,
            "note": "24v/1000 中位 29.9dB/9min；48v/1000 33.1dB/11min；48v/1500 32.1dB/18min（多为难例重训，存在选择偏差）。",
        },
        "note": "只有视角数有强对照（BrainStem 同家族同步数 43 组/42 组正向，中位 +2.97dB；另 5 家族 24→48 全部正向但步数不同）；距离 1.22× 的 6 次会话均为同一模型、无 1.0× 对照，仅作构图默认；点数与 PSNR 负相关（24v ρ=-0.37、48v/1500 ρ=-0.87），只用于欠密检测；复杂度/形状样本不足 3 只展示不采用；MS-SSIM 仅记录，阈值未验证。",
    }


@router.get("/opensplat/calibration/export")
async def opensplat_calibration_export(
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """校准原始数据导出：逐条 run/session/profile，便于离线复算与审计。"""
    from sqlalchemy import select as _select
    from app.models.dev_knowledge import DevModelRun
    from app.models.orbit_capture import OrbitCaptureSession, OrbitCaptureProfile

    runs = (await db.execute(
        _select(DevModelRun).where(
            DevModelRun.status == "completed",
            DevModelRun.created_by.in_((str(current_user.id), "")),
        )
    )).scalars().all()
    run_rows = []
    for r in runs:
        snap = r.snapshot_json or {}
        if isinstance(snap, str):
            try:
                snap = json.loads(snap)
            except Exception:
                snap = {}
        hold = (snap or {}).get("holdout_eval") or {}
        if hold.get("psnr") is None:
            continue
        q = (snap or {}).get("quality") or {}
        p = (snap or {}).get("params") or {}
        d = (snap or {}).get("data") or {}
        run_rows.append({
            "uid": r.uid, "family_key": r.family_key,
            "image_count": d.get("image_count"), "iters": p.get("final_step") or p.get("iters"),
            "res": p.get("res"), "device": p.get("device"),
            "psnr": hold.get("psnr"), "ssim": hold.get("ssim"),
            "ms_ssim": hold.get("ms_ssim"),
            "points": q.get("vertices"), "knn": q.get("knn_outlier_pct"),
            "rel": q.get("rel_outliers"), "duration_sec": r.duration_sec,
        })
    sessions = (await db.execute(
        _select(OrbitCaptureSession).where(
            OrbitCaptureSession.created_by == str(current_user.id)
        )
    )).scalars().all()
    session_rows = []
    for s in sessions:
        mj = s.manifest_json or {}
        if isinstance(mj, str):
            try:
                mj = json.loads(mj)
            except Exception:
                mj = {}
        cap = (mj or {}).get("capture") or {}
        session_rows.append({
            "import_uid": s.import_uid, "family_key": s.family_key,
            "frame_count": s.frame_count, "grade": s.grade,
            "plan_score": cap.get("plan_score"), "shape_kind": cap.get("shape_kind"),
            "radius_scale": (cap.get("trajectory") or {}).get("radiusScale"),
            "qa_pass_rate": cap.get("qa_pass_rate"),
            "qa_frames": len(cap.get("qa_frames") or []),
            "model_stats": cap.get("model_stats"),
        })
    profiles = (await db.execute(
        _select(OrbitCaptureProfile).where(
            OrbitCaptureProfile.deleted_at.is_(None),
            OrbitCaptureProfile.created_by == str(current_user.id),
        )
    )).scalars().all()
    profile_rows = []
    for p in profiles:
        try:
            snap = json.loads(p.snapshot or "{}") if isinstance(p.snapshot, str) else (p.snapshot or {})
            summ = json.loads(p.summary or "{}") if isinstance(p.summary, str) else (p.summary or {})
        except Exception:
            continue
        rig = ((snap or {}).get("rec") or {}).get("rig") or {}
        profile_rows.append({
            "model_name": p.model_name, "mode": (snap or {}).get("recMode") or (summ or {}).get("mode"),
            "cams": rig.get("cameraCount"), "tiers": rig.get("tierCount"),
            "fps": rig.get("timelineFps"), "pass_rate": p.pass_rate, "frames": p.frames,
        })
    return {"schema": "web3d-calibration-export/v1", "runs": run_rows,
            "sessions": session_rows, "profiles": profile_rows,
            "note": "原始记录；分组/中位由校准端点计算，可离线复算。"}


@router.get("/opensplat/imports")
async def list_opensplat_imports(
    profile_id: str = "",
    model_key: str = "",
    limit: int = 50,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """档案下的动作包列表 + 已训练成品（档案页直接展示/预览用）。"""
    from app.models.orbit_capture import OrbitCaptureSession, OrbitCaptureProfile
    from app.models.dev_knowledge import DevModelRun
    from sqlalchemy import select as _select
    from app.services.training_label import build_display_name
    from app.services.moment_quality import assess_moment_quality, rig_cams_from_meta
    import json as _json
    import statistics as _stats

    prof = await db.get(OrbitCaptureProfile, profile_id) if profile_id else None
    if profile_id and prof is None:
        raise HTTPException(status_code=404, detail="录制档案不存在")
    if prof is not None and prof.created_by != str(current_user.id) and getattr(current_user, "role", "") != "admin":
        raise HTTPException(status_code=404, detail="录制档案不存在")

    _norm = _norm_model_key
    pkeys = []
    if prof is not None:
        pkeys = [_norm(prof.model_key.split("/")[-1].rsplit(".", 1)[0]), _norm(prof.model_name or "")]
    if model_key:
        pkeys.append(_norm(model_key.split("/")[-1].rsplit(".", 1)[0]))
    pkeys = [k for k in dict.fromkeys(pkeys) if len(k) >= 3]

    rows = (await db.execute(
        _select(OrbitCaptureSession).order_by(OrbitCaptureSession.created_at.desc())
    )).scalars().all()
    out = []
    _seen_imports = set()
    _run_map: dict[str, list] = {}
    _family_median: dict[str, float] = {}
    _import_uids = [r.import_uid for r in rows if r.status != "failed"]
    if _import_uids:
        _all_runs = (await db.execute(
            _select(DevModelRun).where(
                DevModelRun.import_uid.in_(_import_uids),
                DevModelRun.status == "completed",
            )
        )).scalars().all()
        for _r in _all_runs:
            _run_map.setdefault(_r.import_uid, []).append(_r)
        _import_family = {x.import_uid: x.family_key for x in rows}
        _family_points: dict[str, list[int]] = {}
        for _imp, _runs in _run_map.items():
            _fam = _import_family.get(_imp) or ""
            for _r in _runs:
                if _r.gaussians:
                    _family_points.setdefault(_fam, []).append(int(_r.gaussians))
        _family_median = {k: _stats.median(v) for k, v in _family_points.items() if len(v) >= 3}
    for s in rows:
        if s.status == "failed" or s.import_uid in _seen_imports:
            continue
        _seen_imports.add(s.import_uid)
        if getattr(current_user, "role", "") != "admin" and str(getattr(s, "created_by", "") or "") != str(current_user.id):
            continue
        matched = bool(profile_id and s.profile_id == profile_id)
        if not matched:
            sk = _norm(s.model_key) or _norm(s.family_key)
            matched = bool(sk and pkeys and any(k in sk or sk in k for k in pkeys))
        if not matched:
            continue
        _override = ""
        if prof is not None:
            _pn = _norm(prof.model_name or "")
            _sk = _norm(s.model_key) or _norm(s.family_key)
            if _pn and _sk and (_pn in _sk or _sk in _pn):
                _override = prof.model_name
        mj = s.manifest_json or {}
        best = None
        runs = _run_map.get(s.import_uid, [])
        for r in runs:
            snap = r.snapshot_json or {}
            step = int((snap.get("params") or {}).get("final_step") or 0)
            key = (step, str(r.finished_at or r.created_at or ""))
            if best is None or key > best[0]:
                best = (key, r)
        model = None
        if best is not None:
            r = best[1]
            ply = OPENSLAT_DIR / f"{r.uid}.ply"
            if ply.is_file():
                meta = {}
                mp = OPENSLAT_DIR / f"{r.uid}.meta.json"
                if mp.is_file():
                    try:
                        meta = _json.loads(mp.read_text(encoding="utf-8"))
                    except Exception:
                        meta = {}
                hold = meta.get("holdout_eval") or {}
                quality = meta.get("quality") or {}
                qa = assess_moment_quality(
                    psnr=hold.get("psnr"), ssim=hold.get("ssim"),
                    gaussians=r.gaussians, rel_outliers=quality.get("rel_outliers"),
                    family_median_points=_family_median.get(s.family_key),
                    rig_cams=rig_cams_from_meta(meta),
                )
                model = {
                    "uid": r.uid,
                    "display_name": build_display_name(r.uid, meta, s, _override),
                    "final_step": meta.get("final_step") or best[0][0] or None,
                    "psnr": hold.get("psnr"),
                    "ssim": hold.get("ssim"),
                    "gauss": r.gaussians,
                    "rel_outliers": quality.get("rel_outliers"),
                    "knn_outlier_pct": quality.get("knn_outlier_pct"),
                    "qa": qa,
                }
        out.append({
            "import_uid": s.import_uid,
            "frame_count": s.frame_count,
            "status": s.status,
            "created_at": str(s.created_at or ""),
            "moment": mj.get("moment"),
            "note": mj.get("note"),
            "clip": mj.get("clip"),
            "version": mj.get("version"),
            "cams": mj.get("cams") or mj.get("trainCams"),
            "display_name": (model or {}).get("display_name") or build_display_name(s.import_uid, {}, s, _override),
            "poster_url": f"/api/v1/generation/opensplat/imports/{s.import_uid}/frames/{'poster.jpg' if (OPENSLAT_DIR / '_imports' / s.import_uid / 'images' / 'poster.jpg').is_file() else ((mj.get('frames') or [{}])[0].get('name') or 'cam_00.png')}",
            "download_url": f"/api/v1/generation/opensplat/imports/{s.import_uid}/download",
            "model": model,
        })
        if len(out) >= limit:
            break
    return {"count": len(out), "imports": out}


@router.post("/opensplat")
async def opensplat_generate(
    # ★ 2026-11-26 实测：FastAPI 0.109 + pydantic 2.5 下 Optional[List[UploadFile]]=File(None)
    #   会把重复的 files 字段坍缩成单个文件校验，多图上传直接 422（import-frames 的必填列表不受影响）。
    #   改为显式默认空列表，保持「无文件 + import_uid」路径可用。
    files: List[UploadFile] = File([]),
    # 主体掩码（可选）：与 files 同名 .png，白=主体；有掩码时训练只拟合主体
    masks: List[UploadFile] = File([]),
    # 服务器端自动抠图（rembg/u2netp）：视频抽帧等无掩码场景置 1
    auto_segment: str = Form("0"),
    # COLMAP 匹配器：视频帧用 sequential（带回环），环拍/无序用 exhaustive
    matcher: str = Form(""),
    device: str = Form("cpu"),
    num_threads: int = Form(4),
    max_image_size: int = Form(2000),
    iters: int = Form(0),
    num_downscales: int = Form(-1),
    resolution_schedule: int = Form(0),
    # ---- AI 智能层参数（引擎无关，见 vendors/openSplat/ai/）----
    ai_enabled: str = Form("1"),
    ai_early_stop: str = Form("1"),
    ai_image_filter: str = Form("1"),
    ai_param_advisor: str = Form("0"),
    # ---- v1.3 原生精进参数（初训可调）----
    sh_degree_interval: int = Form(1000),
    downscale_factor: float = Form(1.0),
    import_uid: str = Form(""),
    holdout_image: str = Form(""),
    # 3+ frames default to a fixed holdout so every new run records a quality
    # signal; explicit "0" remains available for legacy/debug runs.
    holdout_auto: str = Form("1"),
    current_user: User | None = Depends(get_optional_current_user),
    db: AsyncSession = Depends(get_db),
    background_tasks: BackgroundTasks = None,
):
    """
    OpenSplat 本地高斯泼溅生成（独立验证入口）

    - 接收多张图片或视频
    - device: cpu / gpu（gpu 仅在检测到 NVIDIA CUDA 时生效，否则自动降级 CPU）
    - num_threads: CPU 训练线程数（1-16，过大对大图爆内存）
    - max_image_size: COLMAP 特征提取图片最大边长（降采样，越小越省内存/越快）
    - ai_enabled / ai_early_stop / ai_image_filter: AI 智能层开关（收敛早停省算力、图片前处理防失败）
    - mock 模式：直接产出占位高斯泼溅产物，写 task_store 供前端轮询
    - 后续替换为 subprocess 调用 vendors/openSplat 真实训练
    """
    # 录制棚导入包：帧与已知机位已在服务端，直接复用，不再二次上传
    import_pkg = None
    capture_session = None
    capture_session_id = ""
    capture_family_key = ""
    capture_manifest_sha = ""
    capture_artifact_sha = ""
    input_kind = "upload"
    if import_uid:
        if current_user is None:
            raise HTTPException(status_code=401, detail="使用导入包训练需要登录")
        _record, capture_session, import_pkg = await _owned_import_record(import_uid, current_user, db)
        if not (import_pkg / "poses.json").exists():
            raise HTTPException(status_code=400, detail="导入包缺少已知机位，无法走位姿直训")
        if capture_session is not None:
            capture_session_id = capture_session.id
            capture_family_key = capture_session.family_key
            capture_manifest_sha = capture_session.manifest_sha256
            capture_artifact_sha = capture_session.artifact_sha256
        input_kind = "known_poses"
    elif not files:
        raise HTTPException(status_code=400, detail="至少需要一个输入文件（图片或视频）")

    device = (device or "cpu").lower()
    num_threads = max(1, min(16, int(num_threads or 4)))
    max_image_size = max(512, int(max_image_size or 2000))
    # AI 开关规范化（1/0）
    ai_enabled = '1' if str(ai_enabled) in ('1', 'true', 'True') else '0'
    ai_early_stop = '1' if (ai_enabled == '1' and str(ai_early_stop) in ('1', 'true', 'True')) else '0'
    ai_image_filter = '1' if (ai_enabled == '1' and str(ai_image_filter) in ('1', 'true', 'True')) else '0'
    # 参数顾问：需 AI 总开关开启（规则策略始终可用，LLM 增强由后端注入配置）
    ai_param_advisor = '1' if (ai_enabled == '1' and str(ai_param_advisor) in ('1', 'true', 'True')) else '0'

    # GPU 请求 → 检测：本机无 NVIDIA 时自动降级 CPU，并提示用户
    gpu = _detect_gpu()
    if device == 'gpu' and not gpu['available']:
        logger.warning(f"[OpenSplat] 请求 GPU 但未检测到 CUDA，自动降级 CPU: {gpu['info']}")
        device = 'cpu'
    uid = f"opensplat_{uuid.uuid4().hex[:8]}"
    upload_dir = UPLOAD_DIR / uid
    upload_dir.mkdir(parents=True, exist_ok=True)

    saved = []
    image_count = 0
    video_count = 0
    if import_pkg is not None:
        # 已知位姿模式：帧来自导入包目录，跳过上传落盘
        image_count = len([x for x in (import_pkg / 'images').iterdir() if x.suffix.lower() in ('.png', '.jpg', '.jpeg')])
        if image_count < 2:
            raise HTTPException(status_code=400, detail="导入包帧数不足")
    elif not files:
        input_kind = "upload"
    for f in (files or []):
        ext = f.filename.split('.')[-1] if '.' in (f.filename or '') else 'bin'
        p = upload_dir / f"{len(saved)}.{ext}"
        with open(p, 'wb') as buf:
            buf.write(await f.read())
        saved.append(str(p))
        ext_l = ext.lower()
        if ext_l in ('mp4', 'mov', 'avi', 'mkv', 'webm', 'm4v'):
            video_count += 1
        elif ext_l in ('jpg', 'jpeg', 'png', 'bmp', 'webp'):
            image_count += 1
    if import_pkg is None:
        input_kind = "video_frames" if video_count else "upload_images"
    # ---- 主体掩码：优先使用上传的 masks（按上传顺序与 files 一一对应）----
    masks_dir = upload_dir / "masks"
    mask_saved = 0
    if masks:
        masks_dir.mkdir(parents=True, exist_ok=True)
        from PIL import Image as _PILImage
        import io as _io
        for idx, mf in enumerate(masks):
            try:
                raw = await mf.read()
                if not raw:
                    continue
                im = _PILImage.open(_io.BytesIO(raw))
                if im.mode in ("RGBA", "LA"):
                    alpha = im.split()[-1]
                    bw = alpha.point(lambda v: 255 if v > 128 else 0)
                else:
                    bw = im.convert("L").point(lambda v: 255 if v > 128 else 0)
                bw.save(masks_dir / f"{idx}.png")
                mask_saved += 1
            except Exception as _me:
                logger.warning(f"[OpenSplat] 掩码 #{idx} 解析失败: {_me}")
        if mask_saved:
            logger.info(f"[OpenSplat] 已接收 {mask_saved} 张主体掩码")
    auto_segment_on = str(auto_segment or "0") in ("1", "true", "True")
    logger.info(f"[OpenSplat] 收到 {len(saved)} 个输入文件 (图片={image_count}, 视频={video_count}), device={device}")

    # 关键校验：3D 高斯泼溅需要同物体不同角度的多张图片（≥2）才能重建。
    # 单张图片没有任何视差，COLMAP 无法注册相机/三角化，必然失败。
    # （视频不算多视角图片；单视频暂不支持，需后续抽帧）
    if image_count < 2 and video_count == 0:
        if import_pkg is None:
            shutil.rmtree(upload_dir, ignore_errors=True)
        raise HTTPException(
            status_code=400,
            detail='单张图片无法生成 3D 高斯泼溅。请上传同物体不同角度的多张图片（建议 8~30 张），或一段环绕拍摄的视频。'
        )
    if video_count > 0 and image_count == 0:
        shutil.rmtree(upload_dir, ignore_errors=True)
        raise HTTPException(
            status_code=400,
            detail='当前版本暂不支持仅视频输入，请上传多张图片，或将视频转为多视角图片后重试。'
        )

    # P3：后端显式选固定 holdout，别再依赖子进程从 args.images_dir 猜。
    # 这样 known_poses 导入包、普通上传、以及 holdout_auto 默认 1 都能真正落一个
    # 可复现的 holdout_image；否则日志里会出现「有 holdout_auto 但没有 --val」。
    if not holdout_image and holdout_auto == '1' and image_count >= 3:
        try:
            if import_pkg is not None:
                candidates = sorted(
                    p.name for p in (import_pkg / 'images').iterdir()
                    if p.suffix.lower() in ('.png', '.jpg', '.jpeg', '.webp')
                )
            else:
                candidates = [
                    Path(p).name for p in saved
                    if Path(p).suffix.lower() in ('.png', '.jpg', '.jpeg', '.webp')
                ]
            if len(candidates) >= 3:
                holdout_image = candidates[len(candidates) // 2]
                logger.info(f"[OpenSplat] P3 holdout_auto 选择 {holdout_image}（{len(candidates)} 帧）")
        except Exception as _he:
            logger.warning(f"[OpenSplat] holdout_auto 选帧失败: {_he}")

    store = get_task_store()
    # 日志保留策略：opensplat logs 超过上限时清理最旧的，避免长期堆积
    try:
        _log_dir = OPENSLAT_LOGS_DIR
        _log_dir.mkdir(parents=True, exist_ok=True)
        if _log_dir.exists():
            _logs = sorted(_log_dir.glob('*.log'), key=lambda f: f.stat().st_mtime)
            _MAX = 50
            if len(_logs) > _MAX:
                for _old in _logs[: len(_logs) - _MAX]:
                    _old.unlink(missing_ok=True)
    except Exception as _e:  # noqa: BLE001
        logger.warning(f"[Generation] 旧 opensplat 日志按时间清理失败（logs 目录可能持续增长）: {type(_e).__name__}: {_e}")
    # ★ 修复：total_iters_int 必须在路由作用域先算（原来只在 real_train_blocking 内部定义，
    #   但 set_task 在调用该函数之前就引用它 → NameError → 500）。
    #   迭代优先级：前端传入 iters > 环境变量 OPENSPLAT_ITERS > 默认 7000（与 real_train_blocking 一致）
    _env_iters = os.getenv('OPENSPLAT_ITERS')
    if iters and int(iters) > 0:
        total_iters_int = int(iters)
    elif _env_iters:
        total_iters_int = int(_env_iters)
    else:
        total_iters_int = 7000
    import time as _t
    if capture_session is not None:
        from app.services import capture_session as capture_svc
        await capture_svc.mark_status(db, import_uid, "training")
    await store.set_task(uid, {
        'status': 'processing',
        'progress': 0,
        'task_type': 'train',
        'message': f'[OpenSplat] 本地高斯泼溅训练中（{device.upper()}）…',
        'engine': 'opensplat',
        'device': device,
        'gpu_info': gpu['info'],
        'total_iters': total_iters_int,  # ★ 告知前端总步数
        'created_at': _t.strftime('%Y-%m-%d %H:%M:%S', _t.localtime()),
        'capture_session_id': capture_session_id,
        'import_uid': import_uid,
        'input_kind': input_kind,
        'ai': {
            'enabled': ai_enabled == '1',
            'early_stop': ai_early_stop == '1',
            'image_filter': ai_image_filter == '1',
            'param_advisor': ai_param_advisor == '1',
        },
    })
    try:
        from app.services.opensplat_db import upsert_task
        await upsert_task(uid, {
            'status': 'processing',
            'progress': 0,
            'task_type': 'train',
            'engine': 'opensplat',
            'device': device,
            'total_iters': total_iters_int,
            'capture_session_id': capture_session_id or None,
            'import_uid': import_uid or None,
            'input_kind': input_kind,
        })
    except Exception as _task_db_e:
        logger.warning(f"[OpenSplat] 初始任务 DB 写入失败: {_task_db_e}")

    def real_train_blocking(uid: str, images_dir: str, progress_holder: dict, poses_json: str = "") -> str:
        """
        真实训练（阻塞）：调用 vendors/openSplat/train_pipeline.py
        串起 COLMAP SfM -> openSplat 训练 -> 落盘 models/opensplat/<uid>.ply
        实时解析 PROGRESS= 行回写真实进度；返回可访问的 result_url；
        失败时抛异常（由调用方标记为 failed，不再静默回退占位）。
        """
        import subprocess as _sp
        from app.config import settings  # noqa: F401  (用于 AI LLM 配置注入)
        # ★ v2.5 路径统一：使用全局 OPENSLAT_DIR 常量（顶层定义），避免硬编码
        opensplat_dir = OPENSLAT_DIR
        opensplat_dir.mkdir(parents=True, exist_ok=True)
        project_root = Path(__file__).resolve().parents[4]  # 兼容老逻辑：用于拼脚本路径
        script = project_root / 'vendors' / 'openSplat' / 'train_pipeline.py'
        if not script.exists():
            raise RuntimeError('train_pipeline.py 不存在')
        # ---- 主体掩码：上传优先；否则按 auto_segment 在本地用 rembg 生成 ----
        # 保留原始 RGB 参与 COLMAP（背景特征有助于定位姿），训练阶段再由 masks/ 忽略背景。
        _use_masks_dir = ''
        try:
            if mask_saved > 0:
                _use_masks_dir = str(masks_dir)
            elif auto_segment_on and import_pkg is None:
                _imgs = [p for p in upload_dir.iterdir()
                         if p.suffix.lower() in ('.png', '.jpg', '.jpeg', '.webp')]
                if _imgs:
                    from rembg import new_session as _rb_session, remove as _rb_remove
                    from PIL import Image as _PI
                    _sess = _rb_session('u2netp')
                    masks_dir.mkdir(parents=True, exist_ok=True)
                    _n = 0
                    for p in _imgs:
                        rgba = _rb_remove(_PI.open(p), session=_sess, post_process_mask=True)
                        a = rgba.split()[-1]
                        bw = a.point(lambda v: 255 if v > 128 else 0)
                        bw.save(masks_dir / (p.stem + '.png'))
                        _n += 1
                    if _n:
                        _use_masks_dir = str(masks_dir)
                        logger.info(f"[OpenSplat] auto_segment(rembg/u2netp) 生成 {_n} 张掩码")
        except Exception as _se:
            logger.warning(f"[OpenSplat] auto_segment 失败（将按全图训练）: {type(_se).__name__}: {_se}")
        # ---- 标准配方：COLMAP 用“去背景图”定位姿（主体特征干净），训练用原图 + masks ----
        # 这样避免 COLMAP 背景种子在训练中残留成浮点，同时保留原图颜色/边缘。
        _seg_colmap_dir = ''
        if _use_masks_dir and not poses_json and import_pkg is None:
            try:
                from PIL import Image as _PI2
                import numpy as _np
                _seg_colmap_dir = str(upload_dir / "colmap_seg")
                (upload_dir / "colmap_seg").mkdir(parents=True, exist_ok=True)
                _cnt = 0
                for _p in upload_dir.iterdir():
                    if _p.suffix.lower() not in ('.png', '.jpg', '.jpeg', '.webp'):
                        continue
                    _mk = Path(_use_masks_dir) / (_p.stem + '.png')
                    if not _mk.exists():
                        continue
                    _im = _PI2.open(_p).convert('RGB')
                    _mk_im = _PI2.open(_mk).convert('L').resize(_im.size)
                    _arr = _np.array(_im)
                    _marr = _np.array(_mk_im) > 128
                    _arr[~_marr] = 0
                    _PI2.fromarray(_arr).save(upload_dir / "colmap_seg" / _p.name)
                    _cnt += 1
                if _cnt:
                    logger.info(f"[OpenSplat] 标准配方：生成去背景定位姿图 {_cnt} 张")
                else:
                    _seg_colmap_dir = ''
            except Exception as _ce:
                _seg_colmap_dir = ''
                logger.warning(f"[OpenSplat] 去背景定位姿图生成失败（回退整图 COLMAP）: {_ce}")
        # 迭代数优先级：前端传入 iters > 环境变量 OPENSPLAT_ITERS > 默认 7000
        # ★ v1.7：用户明确初训默认 7000，不再按设备区分（CPU/GPU 都用 7000）。
        #   若需更大步数请用前端滑块（最大 30000）或环境变量 OPENSPLAT_ITERS。
        env_iters = os.getenv('OPENSPLAT_ITERS')
        if iters and int(iters) > 0:
            final_iters = str(int(iters))
        elif env_iters:
            final_iters = env_iters
        else:
            final_iters = '7000'
        total_iters_int = int(final_iters)  # ★ 供 set_task 使用
        cmd = [
            sys.executable, str(script),
            '--images_dir', images_dir,
            '--uid', uid,
            '--output_dir', str(opensplat_dir),
            '--iters', final_iters,
            '--device', device,
            '--num_threads', str(num_threads),
            '--max_image_size', str(max_image_size),
            '--ai_enabled', ai_enabled,
            '--ai_early_stop', ai_early_stop,
            '--ai_image_filter', ai_image_filter,
            '--ai_param_advisor', ai_param_advisor,
            '--sh_degree_interval', str(max(100, min(5000, int(sh_degree_interval or 1000)))),
            '--downscale_factor', str(max(1.0, float(downscale_factor or 1.0))),
        ]
        if int(num_downscales) >= 0:
            cmd += ['--num_downscales', str(int(num_downscales))]
        if int(resolution_schedule) > 0:
            cmd += ['--resolution_schedule', str(int(resolution_schedule))]
        if poses_json:
            cmd += ['--poses_json', poses_json]
        if (matcher or "").lower() in ("exhaustive", "sequential"):
            cmd += ['--matcher', matcher.lower()]
        if _use_masks_dir:
            cmd += ['--masks_dir', _use_masks_dir]
            if _seg_colmap_dir:
                cmd += ['--colmap_images_dir', _seg_colmap_dir]
                cmd += ['--train_images_dir', str(upload_dir)]
        logger.info(f"[OpenSplat] 调用真实训练: {' '.join(cmd)}")
        # 注入 LLM 配置给 train_pipeline 子进程（供参数顾问的 LLM 增强层使用）
        # 优先从 LLM 管理器读取（其配置可能已由 DB 动态刷新），兜底用 settings(.env)
        _aliyun = None
        _deepseek = None
        try:
            from app.services.llm.llm_client import get_llm_manager
            for _c in get_llm_manager().active_clients():
                if _c.provider == 'aliyun':
                    _aliyun = _c
                elif _c.provider == 'deepseek':
                    _deepseek = _c
        except Exception:
            _aliyun = _deepseek = None
        llm_env = {
            'AI_LLM_ENABLED': '1' if (ai_param_advisor == '1' and settings.AI_LLM_ENABLED) else '0',
            'AI_LLM_PROVIDER': settings.AI_LLM_PROVIDER,
            'AI_ALIYUN_API_KEY': (_aliyun.api_key if _aliyun else settings.AI_ALIYUN_API_KEY),
            'AI_ALIYUN_BASE_URL': (_aliyun.base_url if _aliyun else settings.AI_ALIYUN_BASE_URL),
            'AI_ALIYUN_MODEL': (_aliyun.model if _aliyun else settings.AI_ALIYUN_MODEL),
            'AI_DEEPSEEK_API_KEY': (_deepseek.api_key if _deepseek else settings.AI_DEEPSEEK_API_KEY),
            'AI_DEEPSEEK_BASE_URL': (_deepseek.base_url if _deepseek else settings.AI_DEEPSEEK_BASE_URL),
            'AI_DEEPSEEK_MODEL': (_deepseek.model if _deepseek else settings.AI_DEEPSEEK_MODEL),
        }
        _env = dict(os.environ)
        _env.update(llm_env)
        if capture_session_id:
            _env.update({
                'WEB3D_CAPTURE_SESSION_ID': capture_session_id,
                'WEB3D_CAPTURE_FAMILY_KEY': capture_family_key,
                'WEB3D_CAPTURE_MANIFEST_SHA256': capture_manifest_sha,
                'WEB3D_IMPORT_ARTIFACT_SHA256': capture_artifact_sha,
                'WEB3D_IMPORT_UID': import_uid,
                'WEB3D_INPUT_KIND': input_kind,
            })
        if holdout_image:
            _env['WEB3D_HOLDOUT_IMAGE'] = holdout_image
        elif holdout_auto == '1':
            _env['WEB3D_HOLDOUT_AUTO'] = '1'
        # 强制子进程 stdout/stderr 使用 UTF-8，避免 Windows 下中文日志乱码
        # （train_pipeline 的 print 中文，若默认 GBK 输出、而此处以 utf-8 读取，会变乱码）
        _env['PYTHONIOENCODING'] = 'utf-8'
        # 确保子进程 Python 解释器环境一致
        _env['PYTHONUTF8'] = '1'
        # progress_holder 由调用方提供，用于跨线程回写真实训练进度 + AI 决策信息
        ai_info = progress_holder.setdefault('ai', {})
        # 记录开始时间
        import time as _time
        progress_holder['started_at'] = _time.strftime('%Y-%m-%d %H:%M:%S', _time.localtime())
        # 日志持久化目录：backend/logs/opensplat/<uid>.log（统一日志真源）
        log_dir = OPENSLAT_LOGS_DIR
        log_dir.mkdir(parents=True, exist_ok=True)
        log_file = log_dir / f"{uid}.log"
        stdout_buf = []
        # 用 Popen 实时读 stdout（同时落盘日志），避免训练结束后才一次性写入
        # 传入 _env 注入 LLM 配置供参数顾问使用
        proc = _sp.Popen(cmd, stdout=_sp.PIPE, stderr=_sp.STDOUT, text=True,
                         encoding='utf-8', errors='replace', env=_env)
        # ★ v1.7 注册训练进程到 experimental 全局字典，允许 /cancel API 终止
        try:
            from app.api.v1.experimental import register_process, unregister_process
            register_process(uid, proc)
        except Exception as _e:
            print(f"[WARN] register_process failed: {_e}")
        import re as _re
        _TS_RE = _re.compile(r'^\s*\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]')
        try:
            assert proc.stdout is not None
            with open(log_file, 'w', encoding='utf-8') as lf:
                for line in proc.stdout:
                    line = line.rstrip('\n')
                    # 统一加时间戳：若本行未带 [YYYY-MM-DD HH:MM:SS] 则补当前时间
                    # （COLMAP 等子进程原始输出不含时间戳，这里统一补齐便于排查）
                    if line and not _TS_RE.match(line):
                        line = f"[{_time.strftime('%Y-%m-%d %H:%M:%S')}] {line}"
                    stdout_buf.append(line)
                    lf.write(line + '\n')
                    lf.flush()
                    # 解析 PROGRESS= / AI_* 行
                    # ⚠️ 关键：train_pipeline 的 print 全部带 "[YYYY-MM-DD HH:MM:SS]" 时间戳前缀
                    #   （log() 与 print(f"[{_ts()}]...")），所以不能用 line.startswith(...)；
                    #   改为按 KEY= 子串提取，前缀无关。v1.3.1 进度条卡 5% bug 根因。
                    if 'PROGRESS=' in line:
                        try:
                            pct = int(line.split('PROGRESS=', 1)[1].split()[0])
                            progress_holder['pct'] = pct
                            # 同时解析 step 信息（格式: PROGRESS=N step=3623/7000）
                            if 'step=' in line:
                                step_part = line.split('step=', 1)[1].strip()
                                progress_holder['step_info'] = step_part
                        except Exception:
                            pass
                    elif 'AI_FILTER_ACCEPTED=' in line:
                        ai_info['filter_accepted'] = line.split('AI_FILTER_ACCEPTED=', 1)[1].strip()
                    elif 'AI_FILTER_REJECTED=' in line:
                        ai_info['filter_rejected'] = line.split('AI_FILTER_REJECTED=', 1)[1].strip()
                    elif 'AI_FILTER_REASONS=' in line:
                        try:
                            import json as _json
                            ai_info['filter_reasons'] = _json.loads(line.split('AI_FILTER_REASONS=', 1)[1].strip())
                        except Exception:
                            ai_info['filter_reasons'] = line.split('AI_FILTER_REASONS=', 1)[1].strip()
                    elif 'AI_FILTER_SCENE=' in line:
                        ai_info['scene_warning'] = line.split('AI_FILTER_SCENE=', 1)[1].strip()
                    elif 'AI_EARLY_STOP=' in line:
                        ai_info['early_stop_reason'] = line.split('AI_EARLY_STOP=', 1)[1].strip()
                    elif 'AI_EARLY_STOP_STEPS=' in line:
                        ai_info['actual_steps'] = line.split('AI_EARLY_STOP_STEPS=', 1)[1].strip()
                    elif 'AI_EARLY_STOP_SAVED_RATIO=' in line:
                        ai_info['saved_ratio'] = line.split('AI_EARLY_STOP_SAVED_RATIO=', 1)[1].strip()
                    elif 'AI_ADVISOR_EARLY_STOP=' in line:
                        ai_info['advisor_early_stop'] = line.split('AI_ADVISOR_EARLY_STOP=', 1)[1].strip()
            rc = proc.wait(timeout=60 * 60 * 12)
        except _sp.TimeoutExpired:
            proc.kill()
            progress_holder['started_at'] = progress_holder.get('started_at', '')
            raise RuntimeError(f"openSplat 训练超时（>{60*60*12}s）")
        # 记录结束时间
        # ★ v1.7 注销训练进程（无论成功/异常），让 /cancel API 不再误以为在跑
        try:
            from app.api.v1.experimental import unregister_process
            unregister_process(uid)
        except Exception:
            pass
        progress_holder['finished_at'] = _time.strftime('%Y-%m-%d %H:%M:%S', _time.localtime())
        if rc != 0:
            # 把 train_pipeline 的真实错误透传，便于排查（不再撒谎回退占位）
            err = (proc.stderr or '') or stdout_buf[-5:]
            err_text = '\n'.join(err) if isinstance(err, list) else str(err)
            raise RuntimeError(f"openSplat 训练失败: {err_text[-800:]}")
        result_url = None
        for line in stdout_buf:
            if 'RESULT_URL=' in line:
                result_url = line.split('=', 1)[1].strip()
                break
        if not result_url:
            result_url = f'{OPENSLAT_STATIC_PREFIX}/{uid}.ply'
        return result_url

    def mock_placeholder(uid: str) -> str:
        """占位产物：开源 banana 数据集 COLMAP 重建点云（真实高斯场景文件）。"""
        from shutil import copyfile
        # ★ v2.5 路径统一
        project_root = Path(__file__).resolve().parents[4]
        opensplat_dir = OPENSLAT_DIR
        opensplat_dir.mkdir(parents=True, exist_ok=True)
        out_ply = opensplat_dir / f'{uid}.ply'
        sample_src = project_root / 'vendors' / 'openSplat' / 'validation' / 'datasets' / 'banana' / 'banana' / 'reconstruction.ply'
        if sample_src.exists():
            copyfile(sample_src, out_ply)
            return f'{OPENSLAT_STATIC_PREFIX}/{uid}.ply'
        return ''

    async def train_task():
        # 真实进度由 real_train_blocking 解析 PROGRESS= 写入 progress_holder，
        # 这里用 pump 协程周期性回写 DB（避免子线程调用 async + 不再编造假进度）。
        progress_holder = {'pct': 0, 'done': False, 'ai': {}}
        result_url = ''
        use_real = os.getenv('OPENSPLAT_REAL', '0') == '1'

        async def _pump():
            last = -1
            last_step = ''
            monotonic_pct = 0
            while not progress_holder['done']:
                raw_pct = max(0, min(100, int(progress_holder['pct'] or 0)))
                step = progress_holder.get('step_info', '')
                # 总进度 = COLMAP 前 20% + 训练段 80%；否则 1000 步训练前 20%
                # 会一直停在 20%，看起来像卡死。step 为空表示仍在 COLMAP 阶段。
                target_pct = (20 + round(raw_pct * 0.8)) if step else min(20, raw_pct)
                pct = max(monotonic_pct, target_pct)
                monotonic_pct = pct
                # 同时同步 progress + step_info（让前端能显示步数）
                if pct != last or step != last_step:
                    update_data: dict = {'progress': pct}
                    if step:
                        update_data['step_info'] = step
                        # 从 step_info 提取 total_iters 供续训时使用
                        sm = __import__('re').search(r'(\d+)/(\d+)', step)
                        if sm:
                            update_data['total_iters'] = int(sm.group(2))
                    await store.update_task(uid, update_data)
                    # ★ 单一真源：同步 upsert DB（opensplat_tasks 表），
                    #   进度/阶段跨重启、跨断网仍从 DB 恢复，日志只作审计
                    try:
                        from app.services.opensplat_db import upsert_task
                        db_upd = dict(update_data)
                        db_upd.setdefault('status', 'processing')
                        db_upd['task_type'] = 'train'
                        await upsert_task(uid, db_upd)
                    except Exception:
                        pass
                    last = pct
                    last_step = step
                await asyncio.sleep(1)  # 1秒回写一次，加快前端进度更新

        pump = asyncio.create_task(_pump())
        try:
            if use_real:
                # 把阻塞 subprocess 放进线程，避免卡死事件循环
                result_url = await asyncio.to_thread(
                    real_train_blocking, uid,
                    str((import_pkg / 'images') if import_pkg else upload_dir),
                    progress_holder,
                    str(import_pkg / 'poses.json') if import_pkg else '',
                )
                msg = '[OpenSplat] 生成完成（真实训练：COLMAP + openSplat，含 SH 色彩高斯）'
            else:
                # 默认占位（在未准备好真实引擎或测试时用）
                result_url = await asyncio.to_thread(mock_placeholder, uid)
                msg = '[OpenSplat] 生成完成（占位产物，已落盘 PLY）' if result_url else '[OpenSplat] 生成完成（无占位产物，待接真实 openSplat）'
        except Exception as e:
            # 生产级：失败就明确失败，绝不静默回退占位（否则用户拿到假香蕉点云）
            logger.error(f"[OpenSplat] 真实训练失败: {e}")
            progress_holder['done'] = True
            await pump
            # 失败保留已经到达的阶段进度，避免界面从 99%/20% 突然掉回 0。
            current_task = await store.get_task(uid) or {}
            failed_progress = max(
                int(progress_holder.get('pct') or 0),
                int(current_task.get('progress') or 0),
            )
            failed_step = progress_holder.get('step_info') or current_task.get('step_info') or ''
            await store.update_task(uid, {
                'status': 'failed',
                'progress': failed_progress,
                'step_info': failed_step,
                'result_url': '',
                'task_type': 'train',
                'message': f'[OpenSplat] 真实训练失败: {e}',
                'ai': progress_holder.get('ai') or {},
                'started_at': progress_holder.get('started_at'),
                'finished_at': progress_holder.get('finished_at'),
            })
            # 失败也持久化（DB 单一真源 + 日志列表历史兜底）
            try:
                from app.services.opensplat_db import upsert_task
                await upsert_task(uid, {
                    'status': 'failed',
                    'progress': failed_progress,
                    'step_info': failed_step,
                    'task_type': 'train',
                    'engine': 'opensplat',
                    'message': f'[OpenSplat] 真实训练失败: {e}',
                    'error_detail': str(e),
                    'started_at': progress_holder.get('started_at'),
                    'finished_at': progress_holder.get('finished_at'),
                })
            except Exception as _db_e:
                logger.warning(f"[OpenSplat] DB 持久化失败任务失败: {_db_e}")
            try:
                from app.core.task_store import save_history_task
                full = dict(await store.get_task(uid) or {})
                full['task_id'] = uid
                full['uid'] = uid
                full['engine'] = 'opensplat'
                full['task_type'] = 'train'
                save_history_task(full)
            except Exception as _e:
                logger.warning(f"[OpenSplat] 持久化失败任务失败: {_e}")
            try:
                from app.services.capture_session import mark_status_external
                await mark_status_external(import_uid, "failed", finish=True)
            except Exception as _capture_e:
                logger.warning(f"[OpenSplat] 录制会话失败态回写失败: {_capture_e}")
            return
        progress_holder['done'] = True
        await pump
        # 合并 AI 智能层决策信息（早停步数/图片筛选统计），供前端展示
        ai_info = progress_holder.get('ai') or {}
        await store.update_task(uid, {
            'status': 'completed',
            'progress': 100,
            'result_url': result_url,
            'task_type': 'train',
            'message': msg,
            'ai': ai_info,
            'started_at': progress_holder.get('started_at'),
            'finished_at': progress_holder.get('finished_at'),
        })
        # ★ 完成终态写 DB（单一真源）
        try:
            from app.services.opensplat_db import upsert_task
            await upsert_task(uid, {
                'status': 'completed',
                'progress': 100,
                'result_url': result_url,
                'task_type': 'train',
                'engine': 'opensplat',
                'message': msg,
                'ai': ai_info,
                'started_at': progress_holder.get('started_at'),
                'finished_at': progress_holder.get('finished_at'),
            })
        except Exception as _db_e:
            logger.warning(f"[OpenSplat] DB 持久化完成任务失败: {_db_e}")
        # 持久化到历史（tasks_meta.json），重启后日志/列表不再丢失
        try:
            from app.core.task_store import save_history_task
            full = dict(await store.get_task(uid) or {})
            full['task_id'] = uid
            full['uid'] = uid
            full['engine'] = 'opensplat'
            full['task_type'] = 'train'
            save_history_task(full)
        except Exception as _e:
            logger.warning(f"[OpenSplat] 持久化历史任务失败: {_e}")
        try:
            from app.services.dev_model_history import sync_model_runs_background
            await sync_model_runs_background([uid])
        except Exception as _history_e:
            logger.warning(f"[OpenSplat] 模型履历归档失败: {_history_e}")
        try:
            from app.services.capture_session import mark_status_external
            await mark_status_external(import_uid, "archived", finish=True)
        except Exception as _capture_e:
            logger.warning(f"[OpenSplat] 录制会话完成态回写失败: {_capture_e}")
        try:
            from app.services.quality_gate import evaluate_model_uid_external
            await evaluate_model_uid_external(uid)
        except Exception as _gate_e:
            logger.warning(f"[OpenSplat] 模型门禁影子评估失败: {_gate_e}")

    # 用 BackgroundTasks 保证请求返回后后台任务仍会执行
    if background_tasks is not None:
        background_tasks.add_task(train_task)
    else:
        asyncio.create_task(train_task())

    use_real = os.getenv('OPENSPLAT_REAL', '0') == '1'
    return {
        'uid': uid,
        'status': 'processing',
        'message': 'OpenSplat 训练任务已提交（真实训练）' if use_real else 'OpenSplat 训练任务已提交（占位）',
        'device': device,
        'gpu_available': gpu['available'],
        'gpu_info': gpu['info'],
        'num_threads': num_threads,
        'max_image_size': max_image_size,
    }


# ==================== OpenSplat 迭代精修（--resume 续训）====================

@router.post("/opensplat/refine")
async def opensplat_refine(
    request: Request,
    background_tasks: BackgroundTasks = None,
):
    """
    OpenSplat 迭代精修：基于已有 PLY 模型续训练（--resume）。

    - 接收 ply_path（相对路径）、iters、ssim_weight、split_freq、device、num_threads
    - 调用 train_pipeline.py --resume <ply> 进行续训
    - 返回新任务 uid 供前端轮询
    - 失败时返回明确错误（不静默回退占位）
    """
    try:
        body = await request.json()
        if not isinstance(body, dict):
            raise ValueError("请求体必须是 JSON 对象")
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"请求体必须是 JSON: {e}")

    ply_path = (body.get('ply_path') or '').strip()
    if not ply_path:
        raise HTTPException(status_code=400, detail="缺少 ply_path 参数")
    # 畸形请求体兜底默认（避免 500），范围收敛防错值
    try:
        iters = max(100, min(50000, int(body.get('iters', 3000))))
    except (TypeError, ValueError):
        iters = 3000
    try:
        ssim_weight = max(0.0, min(1.0, float(body.get('ssim_weight', 0.3))))
    except (TypeError, ValueError):
        ssim_weight = 0.3
    # split_freq 必须是整数（openSplat --refine-every 参数要求 int）
    _raw_split = body.get('split_freq', 100)
    try:
        split_freq = int(round(float(_raw_split)))  # 兼容前端误传浮点值（'100.0'），强制转 int
    except (TypeError, ValueError):
        split_freq = 100  # 兜底默认值
    device = str(body.get('device') or 'cpu').lower()
    try:
        num_threads = max(1, min(16, int(body.get('num_threads', 4))))
    except (TypeError, ValueError):
        num_threads = 4
    # 精修检查点保留数量（默认3个，均匀分布；0=不保留中间检查点）
    keep_checkpoints = max(0, min(20, int(body.get('keep_checkpoints', 3))))
    # v1.3 原生精进参数（受 densify 窗口门控，仅窗口内生效；畸形值兜底默认，避免 500）
    try:
        reset_alpha_every = max(1, min(200, int(body.get('reset_alpha_every', 30))))
    except (TypeError, ValueError):
        reset_alpha_every = 30
    try:
        split_screen_size = max(0.01, min(0.5, float(body.get('split_screen_size', 0.05))))
    except (TypeError, ValueError):
        split_screen_size = 0.05
    try:
        stop_screen_size_at = max(500, min(20000, int(body.get('stop_screen_size_at', 4000))))
    except (TypeError, ValueError):
        stop_screen_size_at = 4000
    # 精修 COLMAP 重建分辨率 + AI 开关（与训练设置保持一致）
    try:
        max_image_size = max(512, int(body.get('max_image_size', 2000)))
    except (TypeError, ValueError):
        max_image_size = 2000
    ai_enabled = '1' if str(body.get('ai_enabled', '1')) in ('1', 'true', 'True') else '0'
    ai_early_stop = '1' if (ai_enabled == '1' and str(body.get('ai_early_stop', '1')) in ('1', 'true', 'True')) else '0'
    ai_image_filter = '1' if (ai_enabled == '1' and str(body.get('ai_image_filter', '1')) in ('1', 'true', 'True')) else '0'
    # P1-① SSIM 质量门禁开关（默认开；CPU 大模型可关）
    try:
        ssim_gate = 1 if int(body.get('ssim_gate', 1)) != 0 else 0
    except (TypeError, ValueError):
        ssim_gate = 1

    # GPU 检测与降级
    gpu = _detect_gpu()
    if device == 'gpu' and not gpu['available']:
        logger.warning(f"[OpenSplat/Refine] 请求 GPU 但未检测到 CUDA，自动降级 CPU: {gpu['info']}")
        device = 'cpu'

    # 解析 PLY 绝对路径
    project_root = Path(__file__).resolve().parents[4]
    # ply_path 可能是 /static-models/opensplat/xxx.ply 或 static-models/opensplat/xxx.ply
    clean_ply = ply_path.lstrip('/')
    abs_ply = project_root / clean_ply
    if not abs_ply.exists():
        # 尝试 models/opensplat/ 目录
        alt_ply = project_root / 'models' / 'opensplat' / Path(clean_ply).name
        if alt_ply.exists():
            abs_ply = alt_ply
        else:
            raise HTTPException(status_code=404, detail=f"PLY 文件不存在: {clean_ply}")

    # ★ v2.49 同一源 PLY 精修复用 uid：若前端传入 source_uid（产生该 PLY 的源任务 uid），
    #   精修任务 uid 稳定推导为 f"refine_{source_uid}"，对同一源 PLY 多次精修会覆盖同一条任务记录，
    #   而非每次生成新任务（解决"每点一次精修生成一条新日志"问题）。
    #   未传 source_uid 时退化为随机 uid，兼容老前端。
    source_uid = (body.get('source_uid') or '').strip()
    if source_uid:
        uid = f"refine_{source_uid}"
    else:
        uid = f"refine_{uuid.uuid4().hex[:8]}"
    store = get_task_store()
    import time as _t
    await store.set_task(uid, {
        'status': 'processing',
        'progress': 0,
        'task_type': 'refine',
        'message': f'[OpenSplat/Refine] 迭代精修中（{device.upper()}，{iters} 步）…',
        'engine': 'opensplat',
        'device': device,
        'gpu_info': gpu['info'],
        'created_at': _t.strftime('%Y-%m-%d %H:%M:%S', _t.localtime()),
        'source_ply': clean_ply,
        'source_uid': source_uid,
        'iters': iters,
    })

    async def refine_task():
        """后台执行精修训练"""
        progress_holder = {'pct': 0, 'done': False, 'ai': {}}
        result_url = ''

        async def _pump():
            last = -1
            last_step = ''
            while not progress_holder['done']:
                pct = progress_holder['pct']
                step = progress_holder.get('step_info', '')
                if pct != last or step != last_step:
                    updates = {'progress': pct}
                    if 'step_info' in progress_holder:
                        updates['step_info'] = progress_holder['step_info']
                    await store.update_task(uid, updates)
                    # ★ 单一真源：同步 upsert DB（opensplat_tasks 表）
                    try:
                        from app.services.opensplat_db import upsert_task
                        db_upd = dict(updates)
                        db_upd.setdefault('status', 'processing')
                        db_upd['task_type'] = 'refine'
                        await upsert_task(uid, db_upd)
                    except Exception:
                        pass
                    last = pct
                    last_step = step
                await asyncio.sleep(1)  # 1秒回写一次，加快前端进度更新

        pump = asyncio.create_task(_pump())
        try:
            result_url = await asyncio.to_thread(
                _refine_train_blocking, uid, str(abs_ply), iters,
                ssim_weight, split_freq, device, num_threads, keep_checkpoints, progress_holder,
                reset_alpha_every, split_screen_size, stop_screen_size_at,
                max_image_size, ai_enabled, ai_early_stop, ai_image_filter, ssim_gate
            )
            msg = f'[OpenSplat/Refine] 精修完成（{iters} 步，结果已落盘）'
        except Exception as e:
            logger.error(f"[OpenSplat/Refine] 精修失败: {e}")
            progress_holder['done'] = True
            await pump
            await store.update_task(uid, {
                'status': 'failed',
                'progress': 0,
                'result_url': '',
                'task_type': 'refine',
                'message': f'[OpenSplat/Refine] 精修失败: {e}',
            })
            # 失败也持久化（DB 单一真源 + 历史兜底）
            try:
                from app.services.opensplat_db import upsert_task
                await upsert_task(uid, {
                    'status': 'failed',
                    'progress': 0,
                    'task_type': 'refine',
                    'engine': 'opensplat',
                    'message': f'[OpenSplat/Refine] 精修失败: {e}',
                    'error_detail': str(e),
                })
            except Exception as _db_e:
                logger.warning(f"[OpenSplat/Refine] DB 持久化失败任务失败: {_db_e}")
            try:
                from app.core.task_store import save_history_task
                full = dict(await store.get_task(uid) or {})
                full['task_id'] = uid
                full['uid'] = uid
                full['engine'] = 'opensplat'
                full['task_type'] = 'refine'
                save_history_task(full)
            except Exception as _e:
                logger.warning(f"[OpenSplat/Refine] 持久化失败任务失败: {_e}")
            return

        progress_holder['done'] = True
        await pump
        _upd = {
            'status': 'completed',
            'progress': 100,
            'result_url': result_url,
            'message': msg,
            'device': device,
            'iters': iters,
            'ai': progress_holder.get('ai') or {},
            'started_at': progress_holder.get('started_at'),
            'finished_at': progress_holder.get('finished_at'),
        }
        # v1.3 质量门禁：把 REFINE_* 指标（步数/高斯 before-after）随任务返回，供前端真实展示
        _metrics = progress_holder.get('metrics') or {}
        if _metrics:
            _upd['metrics'] = _metrics
        await store.update_task(uid, _upd)
        # ★ 完成终态写 DB（单一真源）
        try:
            from app.services.opensplat_db import upsert_task
            await upsert_task(uid, {
                'status': 'completed',
                'progress': 100,
                'result_url': result_url,
                'message': msg,
                'device': device,
                'task_type': 'refine',
                'engine': 'opensplat',
                'ai': progress_holder.get('ai') or {},
                'started_at': progress_holder.get('started_at'),
                'finished_at': progress_holder.get('finished_at'),
            })
        except Exception as _db_e:
            logger.warning(f"[OpenSplat/Refine] DB 持久化完成任务失败: {_db_e}")
        # 持久化到历史（tasks_meta.json），重启后日志/列表不再丢失
        try:
            from app.core.task_store import save_history_task
            full = dict(await store.get_task(uid) or {})
            full['task_id'] = uid
            full['uid'] = uid
            full['engine'] = 'opensplat'
            full['task_type'] = 'refine'
            save_history_task(full)
        except Exception as _e:
            logger.warning(f"[OpenSplat/Refine] 持久化历史任务失败: {_e}")
        try:
            from app.services.dev_model_history import sync_model_runs_background
            await sync_model_runs_background([uid])
        except Exception as _history_e:
            logger.warning(f"[OpenSplat/Refine] 模型履历归档失败: {_history_e}")

    if background_tasks is not None:
        background_tasks.add_task(refine_task)
    else:
        asyncio.create_task(refine_task)

    return {
        'uid': uid,
        'status': 'processing',
        'message': f'OpenSplat 精修任务已提交（{iters} 步，{device.upper()}）',
        'device': device,
        'source_ply': clean_ply,
    }


def _refine_train_blocking(
    uid: str, ply_path: str, iters: int,
    ssim_weight: float, split_freq: int,
    device: str, num_threads: int,
    keep_checkpoints: int = 3,
    progress_holder: dict | None = None,
    reset_alpha_every: int = 30,
    split_screen_size: float = 0.05,
    stop_screen_size_at: int = 4000,
    max_image_size: int = 2000,
    ai_enabled: str = '1',
    ai_early_stop: str = '1',
    ai_image_filter: str = '1',
    ssim_gate: int = 1,
) -> str:
    """阻塞式精修训练：调用 train_pipeline.py --resume <ply>"""
    import subprocess as _sp
    # ★ v2.5 路径统一
    project_root = Path(__file__).resolve().parents[4]
    opensplat_dir = OPENSLAT_DIR
    opensplat_dir.mkdir(parents=True, exist_ok=True)
    script = project_root / 'vendors' / 'openSplat' / 'train_pipeline.py'

    cmd = [
        sys.executable, str(script),
        '--resume', ply_path,
        '--uid', uid,
        '--output_dir', str(opensplat_dir),
        '--iters', str(iters),
        '--device', device,
        '--num_threads', str(num_threads),
        '--ssim_weight', str(ssim_weight),
        '--split_freq', str(split_freq),
        '--keep_checkpoints', str(keep_checkpoints),
        '--reset_alpha_every', str(reset_alpha_every),
        '--split_screen_size', str(split_screen_size),
        '--stop_screen_size_at', str(stop_screen_size_at),
        '--max_image_size', str(max_image_size),
        '--ai_enabled', str(ai_enabled),
        '--ai_early_stop', str(ai_early_stop),
        '--ai_image_filter', str(ai_image_filter),
        '--ssim_gate', str(ssim_gate),
    ]
    logger.info(f"[OpenSplat/Refine] 调用精修训练: {' '.join(cmd)}")

    _env = dict(os.environ)
    _env['PYTHONIOENCODING'] = 'utf-8'
    _env['PYTHONUTF8'] = '1'

    log_dir = OPENSLAT_LOGS_DIR
    log_dir.mkdir(parents=True, exist_ok=True)
    log_file = log_dir / f"{uid}.log"

    proc = _sp.Popen(cmd, stdout=_sp.PIPE, stderr=_sp.STDOUT, text=True,
                     encoding='utf-8', errors='replace', env=_env)

    # ★ v2.63 注册精修进程到 experimental 全局字典（修复早停/cancel 找不到进程的 bug）
    try:
        from app.api.v1.experimental import register_process
        register_process(uid, proc)
    except Exception as _e:
        print(f"[WARN] refine register_process failed: {_e}")

    stdout_buf = []
    import re as _re
    _TS_RE = _re.compile(r'^\s*\[\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}\]')
    # v1.3 质量门禁：解析 pipeline 打印的精修指标 REFINE_SOURCE_STEP / EFFECTIVE_N / SOURCE_GAUSS / OUTPUT_GAUSS
    _REFINE_METRIC_RE = _re.compile(r'REFINE_(SOURCE_STEP|EFFECTIVE_N|SOURCE_GAUSS|OUTPUT_GAUSS)=(\d+)')
    # P1-① SSIM 门禁指标（浮点 + 布尔）
    _REFINE_SSIM_RE = _re.compile(r'REFINE_(SSIM_BEFORE|SSIM_AFTER|PSNR_BEFORE|PSNR_AFTER)=([\d.]+)')
    _REFINE_IMPROVED_RE = _re.compile(r'REFINE_IMPROVED=(true|false)')
    import time as _time
    progress_holder['started_at'] = _time.strftime('%Y-%m-%d %H:%M:%S', _time.localtime())

    try:
        assert proc.stdout is not None
        with open(log_file, 'w', encoding='utf-8') as lf:
            for line in proc.stdout:
                line = line.rstrip('\n')
                if line and not _TS_RE.match(line):
                    line = f"[{_time.strftime('%Y-%m-%d %H:%M:%S')}] {line}"
                stdout_buf.append(line)
                lf.write(line + '\n')
                lf.flush()
                # ⚠️ train_pipeline 的 print 带 [ts] 前缀，所以用 'PROGRESS=' in line 而非 startswith
                if 'PROGRESS=' in line:
                    try:
                        pct = int(line.split('PROGRESS=', 1)[1].split()[0])
                        progress_holder['pct'] = pct
                        # 同时解析 step 信息（格式: PROGRESS=59 step=1776/3000）
                        if 'step=' in line:
                            step_part = line.split('step=', 1)[1].strip()
                            progress_holder['step_info'] = step_part
                    except Exception:
                        pass
                # v1.3：抓取 REFINE_* 指标（regex .search 已自动忽略前缀）
                _rm = _REFINE_METRIC_RE.search(line)
                if _rm:
                    try:
                        progress_holder.setdefault('metrics', {})[_rm.group(1)] = int(_rm.group(2))
                    except Exception:
                        pass
                # P1-① SSIM/PSNR 指标
                _rs = _REFINE_SSIM_RE.search(line)
                if _rs:
                    try:
                        progress_holder.setdefault('metrics', {})[_rs.group(1)] = float(_rs.group(2))
                    except Exception:
                        pass
                _ri = _REFINE_IMPROVED_RE.search(line)
                if _ri:
                    progress_holder.setdefault('metrics', {})['IMPROVED'] = _ri.group(1) == 'true'
        rc = proc.wait(timeout=60 * 60 * 12)
    except _sp.TimeoutExpired:
        proc.kill()
        raise RuntimeError(f"openSplat 精修超时（>{60*60*12}s）")
    finally:
        # ★ v1.7 注销精修进程
        try:
            from app.api.v1.experimental import unregister_process
            unregister_process(uid)
        except Exception:
            pass
        # ★ v2.53 清理 Docker 僵尸容器（异常退出/超时时容器不会自动删除）
        try:
            from app.api.v1.experimental import _cleanup_opensplat_docker_containers
            cleaned = _cleanup_opensplat_docker_containers(uid)
            if cleaned > 0:
                logger.info(f"[REFINE] finally 已清理 {cleaned} 个僵尸容器 uid={uid}")
        except Exception:
            pass

    progress_holder['finished_at'] = _time.strftime('%Y-%m-%d %H:%M:%S', _time.localtime())
    if rc != 0:
        err_text = '\n'.join(stdout_buf[-5:]) if stdout_buf else ''
        raise RuntimeError(f"openSplat 精修失败 (exit={rc}): {err_text[-800:]}")

    result_url = None
    for line in stdout_buf:
        if 'RESULT_URL=' in line:
            result_url = line.split('=', 1)[1].strip()
            break
    if not result_url:
        result_url = f'{OPENSLAT_STATIC_PREFIX}/{uid}.ply'
    return result_url


# ==================== SF3D Generation ====================

@router.post("/sf3d/upload")
async def sf3d_upload_and_generate(
    file: UploadFile = File(...),
):
    """
    SF3D生成 - 极速高质量3D生成 (~0.5秒)
    
    - GitHub: https://github.com/Stability-AI/generative-models
    - 速度: ~0.5秒 | 显存: 9GB | 许可证: Apache-2.0
    """
    if not file.content_type or not file.content_type.startswith('image/'):
        raise HTTPException(status_code=400, detail="Only image files are allowed")
    
    file_ext = file.filename.split('.')[-1] if '.' in file.filename else 'jpg'
    temp_path = UPLOAD_DIR / f"sf3d_{uuid.uuid4()}.{file_ext}"
    
    try:
        with open(temp_path, 'wb') as buffer:
            content = await file.read()
            buffer.write(content)
        
        service = get_sf3d_service()
        result = await service.generate_from_image(str(temp_path))
        
        return {
            "uid": result["uid"],
            "status": result["status"],
            "generation_time": result.get("generation_time"),
            "warning": result.get("warning")
        }
    except Exception as e:
        logger.error(f"SF3D generation failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


# ==================== TripoSR Generation ====================

@router.post("/triposr/upload")
async def triposr_upload_and_generate(
    file: UploadFile = File(...),
):
    """
    TripoSR生成 - 超快概念验证 (<1秒)
    
    - GitHub: https://github.com/VAST-AI-Research/TripoSR
    - 速度: <1秒 | 显存: 4-6GB | 许可证: MIT
    """
    if not file.content_type or not file.content_type.startswith('image/'):
        raise HTTPException(status_code=400, detail="Only image files are allowed")
    
    file_ext = file.filename.split('.')[-1] if '.' in file.filename else 'jpg'
    temp_path = UPLOAD_DIR / f"triposr_{uuid.uuid4()}.{file_ext}"
    
    try:
        with open(temp_path, 'wb') as buffer:
            content = await file.read()
            buffer.write(content)
        
        service = get_triposr_service()
        result = await service.generate_from_image(str(temp_path))
        
        return {
            "uid": result["uid"],
            "status": result["status"],
            "generation_time": result.get("generation_time"),
            "warning": result.get("warning")
        }
    except Exception as e:
        logger.error(f"TripoSR generation failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


# ==================== InstantMesh Generation ====================

@router.post("/instantmesh/upload")
async def instantmesh_upload_and_generate(
    file: UploadFile = File(...),
):
    """
    InstantMesh生成 - 精细网格生成 (10-25秒)
    
    - GitHub: https://github.com/TencentARC/InstantMesh
    - 速度: 10-25秒 | 显存: 8-12GB | 许可证: 待确认
    """
    if not file.content_type or not file.content_type.startswith('image/'):
        raise HTTPException(status_code=400, detail="Only image files are allowed")
    
    file_ext = file.filename.split('.')[-1] if '.' in file.filename else 'jpg'
    temp_path = UPLOAD_DIR / f"instantmesh_{uuid.uuid4()}.{file_ext}"
    
    try:
        with open(temp_path, 'wb') as buffer:
            content = await file.read()
            buffer.write(content)
        
        service = get_instantmesh_service()
        result = await service.generate_from_image(str(temp_path))
        
        return {
            "uid": result["uid"],
            "status": result["status"],
            "generation_time": result.get("generation_time"),
            "warning": result.get("warning")
        }
    except Exception as e:
        logger.error(f"InstantMesh generation failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))


# ==================== TRELLIS.2 Generation ====================

@router.post("/trellis2/upload")
async def trellis2_upload_and_generate(
    file: UploadFile = File(...),
):
    """
    TRELLIS.2 生成 - Microsoft Research 高质量3D模型
    
    - GitHub: https://github.com/microsoft/TRELLIS.2
    - 参数: 4B | 部署: HuggingFace/Docker/Local
    """
    if not file.content_type or not file.content_type.startswith('image/'):
        raise HTTPException(status_code=400, detail="Only image files are allowed")
    
    file_ext = file.filename.split('.')[-1] if '.' in file.filename else 'jpg'
    uid = f"trellis2_{uuid.uuid4().hex[:12]}"
    temp_path = UPLOAD_DIR / f"trellis2_{uid}.{file_ext}"
    output_dir = Path("./uploads/trellis2")
    output_dir.mkdir(parents=True, exist_ok=True)
    output_path = output_dir / f"{uid}.glb"
    
    try:
        with open(temp_path, 'wb') as buffer:
            content = await file.read()
            buffer.write(content)
        
        # 从配置读取 TRELLIS.2 设置
        from app.config import settings as app_settings
        from app.services.generation.trellis2_service import Trellis2DeployMode
        
        deploy_mode = app_settings.TRELLIS2_DEPLOY_MODE or "huggingface"
        hf_token = app_settings.TRELLIS2_HF_TOKEN or os.getenv('HF_TOKEN', '') or os.getenv('HUGGING_FACE_HUB_TOKEN', '')
        docker_url = app_settings.TRELLIS2_DOCKER_URL or "http://localhost:7860"
        
        service = get_trellis2_service(
            hf_token=hf_token,
            deploy_mode=deploy_mode,
            docker_url=docker_url,
        )
        
        result = await service.generate(
            image_path=str(temp_path),
            output_path=str(output_path),
        )
        
        if not result.get('success'):
            raise Exception(result.get('error', '生成失败'))
        
        return {
            "uid": uid,
            "status": "completed",
            "generation_time": result.get("generation_time"),
            "message": "TRELLIS.2 生成完成",
            "download_url": f"/api/v1/generation/download/{uid}",
        }
    except Exception as e:
        logger.error(f"TRELLIS.2 generation failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        # 清理临时文件
        if os.path.exists(temp_path):
            os.remove(temp_path)


# ==================== Gamba Generation ====================

@router.post("/gamba/upload")
async def gamba_upload_and_generate(
    file: UploadFile = File(...),
):
    """
    Gamba 生成 - Skywork AI 超快3D高斯泼溅
    
    - GitHub: https://github.com/SkyworkAI/Gamba
    - 速度: ~50ms推理 | 部署: HuggingFace/Docker
    """
    if not file.content_type or not file.content_type.startswith('image/'):
        raise HTTPException(status_code=400, detail="Only image files are allowed")
    
    file_ext = file.filename.split('.')[-1] if '.' in file.filename else 'jpg'
    uid = f"gamba_{uuid.uuid4().hex[:12]}"
    temp_path = UPLOAD_DIR / f"gamba_{uid}.{file_ext}"
    output_dir = Path("./uploads/gamba")
    output_dir.mkdir(parents=True, exist_ok=True)
    output_path = output_dir / f"{uid}"
    
    try:
        with open(temp_path, 'wb') as buffer:
            content = await file.read()
            buffer.write(content)
        
        from app.config import settings as app_settings
        
        hf_token = app_settings.GAMBA_HF_TOKEN or os.getenv('HF_TOKEN', '') or os.getenv('HUGGING_FACE_HUB_TOKEN', '')
        docker_url = app_settings.GAMBA_DOCKER_URL or "http://localhost:7861"
        output_format = app_settings.GAMBA_OUTPUT_FORMAT or "ply"
        
        service = GambaService(
            hf_token=hf_token,
            hf_model=app_settings.GAMBA_HF_MODEL or "SkyworkAI/Gamba",
            docker_url=docker_url,
            output_format=output_format,
        )
        
        result = await service.generate(
            image_path=str(temp_path),
            output_path=str(output_path),
        )
        
        if not result.get('success'):
            raise Exception(result.get('error', '生成失败'))
        
        return {
            "uid": uid,
            "status": "completed",
            "generation_time": result.get("generation_time"),
            "message": "Gamba 生成完成",
            "download_url": f"/api/v1/generation/download/{uid}",
        }
    except Exception as e:
        logger.error(f"Gamba generation failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if os.path.exists(temp_path):
            os.remove(temp_path)


# ==================== Tongyi3D Generation ====================

@router.post("/tongyi3d/upload")
async def tongyi3d_upload_and_generate(
    file: UploadFile = File(...),
):
    """
    通义3D 生成 - 阿里云 DashScope 云端生成
    
    - 文档: https://help.aliyun.com/zh/model-studio/
    - 端点: dashscope.aliyuncs.com
    """
    if not file.content_type or not file.content_type.startswith('image/'):
        raise HTTPException(status_code=400, detail="Only image files are allowed")
    
    file_ext = file.filename.split('.')[-1] if '.' in file.filename else 'jpg'
    uid = f"tongyi3d_{uuid.uuid4().hex[:12]}"
    temp_path = UPLOAD_DIR / f"tongyi3d_{uid}.{file_ext}"
    
    try:
        with open(temp_path, 'wb') as buffer:
            content = await file.read()
            buffer.write(content)
        
        from app.config import settings as app_settings
        
        api_key = app_settings.TONGYI3D_API_KEY or os.getenv('DASHSCOPE_API_KEY', '')
        if not api_key:
            raise HTTPException(status_code=503, detail="通义3D API密钥未配置，请在 设置 > API密钥 页面配置 TONGYI3D_API_KEY")
        
        service = Tongyi3DCloudService(
            api_key=api_key,
            model=app_settings.TONGYI3D_MODEL or "tongyi-3d-v1",
            endpoint=app_settings.TONGYI3D_ENDPOINT or "dashscope.aliyuncs.com",
        )
        
        result = await service.generate_from_image(str(temp_path))
        
        return {
            "uid": result.get("uid", uid),
            "status": result.get("status", "submitted"),
            "generation_time": result.get("generation_time"),
            "message": result.get("message", "通义3D 任务已提交"),
        }
    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Tongyi3D generation failed: {e}", exc_info=True)
        raise HTTPException(status_code=500, detail=str(e))
    finally:
        if os.path.exists(temp_path):
            os.remove(temp_path)


# ---------- 录制棚 → 训练：帧导入（闭环入口） ----------
# 为什么单独建接口：/static-models 有扩展名白名单（防 _work_ 原图泄露），
# 训练帧是 PNG，不能靠静态挂载暴露；这里用受控的 uid + basename 读取。
IMPORTS_DIR = OPENSLAT_DIR / "_imports"
_ALLOWED_IMPORT_EXT = {'.png', '.jpg', '.jpeg', '.webp'}


def _import_dir(uid: str) -> Path:
    import re as _re
    if not _re.fullmatch(r'orbit_[0-9a-f]{8}', uid or ''):
        raise HTTPException(status_code=400, detail="非法导入 ID")
    return IMPORTS_DIR / uid


def _validate_poses_obj(poses_obj, rig_radius_m=None):
    """导入位姿护栏（M2，2026-12-08）。

    背景：`import-frames` 原先只判「是 dict 且有 images」，不校验数值，
    导致 target 距离被写成 1.0（真值 2.7033）也能通过；而 `seed_hull.py` 把
    |target-position| 当反投影深度 → 点云缩 2.7 倍 → 渲染成噪点、PSNR 10.25。

    分级策略（避免误伤有意调整）：
      · 硬拦（issues）：结构非法 / 帧间距离离散>50% / 与录制半径偏离>50% / fov>90
      · 仅告警（warnings）：偏离 5%~50%、fov 帧间不一致

    返回 (ok, issues, warnings, stats)。
    """
    issues: list[str] = []
    warnings: list[str] = []
    stats: dict = {}
    imgs = poses_obj.get("images") if isinstance(poses_obj, dict) else None
    if not isinstance(imgs, list) or len(imgs) < 2:
        return False, ["poses.images 至少需要 2 帧"], warnings, stats

    dists: list[float] = []
    bad = 0
    for im in imgs:
        if not isinstance(im, dict):
            bad += 1
            continue
        p, t = im.get("position"), im.get("target")
        try:
            if not (isinstance(p, (list, tuple)) and len(p) == 3
                    and isinstance(t, (list, tuple)) and len(t) == 3):
                bad += 1
                continue
            pv = [float(x) for x in p]
            tv = [float(x) for x in t]
            d = ((pv[0] - tv[0]) ** 2 + (pv[1] - tv[1]) ** 2 + (pv[2] - tv[2]) ** 2) ** 0.5
            if d != d or d <= 1e-6:  # NaN / 退化
                bad += 1
                continue
            dists.append(d)
        except Exception:
            bad += 1
    if bad:
        issues.append(f"{bad}/{len(imgs)} 帧的 position/target 非法（需 3 个有限数值）")

    if len(dists) >= 2:
        dmin, dmax = min(dists), max(dists)
        med = sorted(dists)[len(dists) // 2]
        spread = (dmax - dmin) / max(dmin, 1e-9)
        stats.update({
            "distance_min": round(dmin, 4),
            "distance_max": round(dmax, 4),
            "distance_median": round(med, 4),
            "spread_pct": round(spread * 100, 2),
        })
        if spread > 0.5:
            issues.append(f"帧间 target 距离离散 {spread * 100:.1f}%（>50%），疑似位姿错配")
        if rig_radius_m and rig_radius_m > 0:
            ratio = med / float(rig_radius_m)
            dev = abs(ratio - 1.0)
            stats["rig_radius_m"] = round(float(rig_radius_m), 4)
            stats["ratio_vs_rig"] = round(ratio, 3)
            if dev > 0.5:
                issues.append(
                    f"target 距离中位 {med:.3f} 与录制半径 {float(rig_radius_m):.3f} "
                    f"偏离 {dev * 100:.0f}%（>50%）：点云会被缩放、渲染整体错位（历史实测 PSNR 掉到 10）"
                )
            elif dev > 0.05:
                warnings.append(f"target 距离与录制半径偏离 {dev * 100:.0f}%（5%~50%，已记录未拦截）")

    fovs = [im.get("fovDeg") for im in imgs if isinstance(im, dict) and im.get("fovDeg") is not None]
    if fovs:
        fmin, fmax = min(fovs), max(fovs)
        stats["fov_deg"] = fmax
        if fmax > 90:
            issues.append(f"fovDeg={fmax} 超出合理范围（>90°），疑似水平/垂直 FOV 混用")
        if fmax - fmin > 0.5:
            warnings.append(f"帧间 fovDeg 不一致（{fmin}~{fmax}）")

    return (not issues), issues, warnings, stats


def _import_response(uid: str, record: dict, session=None) -> dict:
    base = f"/api/v1/generation/opensplat/imports/{uid}/frames"
    data = {
        "uid": uid,
        "count": int(record.get("frame_count") or 0),
        "hasPoses": bool(record.get("has_poses")),
        "meta": record.get("meta") or {},
        "frames": [
            {"name": x["name"], "url": f"{base}/{x['name']}"}
            for x in record.get("frames", [])
        ],
    }
    if session is not None:
        data.update({
            "captureSessionId": session.id,
            "artifactSha256": session.artifact_sha256,
            "manifestSha256": session.manifest_sha256,
            "captureSession": {
                "id": session.id,
                "family_key": session.family_key,
                "grade": session.grade,
                "manifest_sha256": session.manifest_sha256,
                "artifact_sha256": session.artifact_sha256,
                "status": session.status,
            },
        })
    return {"success": True, "data": data}


@router.post("/opensplat/import-frames")
async def opensplat_import_frames(
    files: List[UploadFile] = File(...),
    meta: str = Form("{}"),
    poses: str = Form(""),
    capture_token: str = Form(""),
    profile_id: str = Form(""),
    model_key: str = Form(""),
    family_key: str = Form(""),
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """把录制棚帧落盘，并创建/复用不可变 CaptureSession。"""
    import json as _json
    import re as _re
    from app.models.orbit_capture import OrbitCaptureProfile
    from app.services import capture_session as capture_svc

    if len(files) < 2:
        raise HTTPException(status_code=400, detail="至少需要 2 张帧图")
    user_id = str(current_user.id)

    _rig_radius = None
    if profile_id:
        profile = await db.get(OrbitCaptureProfile, profile_id)
        if profile is None:
            profile_id = ""
        elif profile.created_by != user_id and getattr(current_user, "role", "") != "admin":
            raise HTTPException(status_code=404, detail="录制档案不存在")
        else:
            model_key = model_key or profile.model_key
            family_key = family_key or profile.model_key
            # 录制半径是位姿契约的天然基准（target 距离应≈rigRadiusM），用于 M2 护栏
            try:
                _snap0 = _json.loads(profile.snapshot) if isinstance(profile.snapshot, str) else (profile.snapshot or {})
                _rig_radius = float(_snap0.get("rigRadiusM") or 0) or None
            except Exception:
                _rig_radius = None

    uid = f"orbit_{uuid.uuid4().hex[:8]}"
    dest = _import_dir(uid)
    (dest / "images").mkdir(parents=True, exist_ok=True)
    saved = []
    for f in files:
        raw = Path(f.filename or "frame.png").name
        stem, ext = os.path.splitext(raw)
        ext = ext.lower() if ext.lower() in _ALLOWED_IMPORT_EXT else ".png"
        safe = _re.sub(r'[^0-9A-Za-z_.-]', '_', f"{stem[:80]}{ext}")
        body = await f.read()
        if not body:
            continue
        target = dest / "images" / safe
        if target.exists():
            shutil.rmtree(dest, ignore_errors=True)
            raise HTTPException(status_code=400, detail=f"帧文件名重复：{raw}")
        target.write_bytes(body)
        saved.append({"name": safe, "size": len(body)})
    if len(saved) < 2:
        shutil.rmtree(dest, ignore_errors=True)
        raise HTTPException(status_code=400, detail="有效帧不足 2 张")
    try:
        meta_obj = _json.loads(meta or "{}")
    except Exception:
        meta_obj = {}
    if str(meta_obj.get("clientGrade") or "").lower() == "reject":
        shutil.rmtree(dest, ignore_errors=True)
        blockers = meta_obj.get("clientBlockers") or []
        detail = "素材等级 reject，已阻止创建训练导入包"
        if blockers:
            detail += "：" + "；".join(str(x) for x in blockers[:3])
        raise HTTPException(status_code=400, detail=detail)
    record = {
        "uid": uid,
        "source": "orbit-capture",
        "created_at": __import__("datetime").datetime.now().isoformat(timespec="seconds"),
        "user_id": user_id,
        "frame_count": len(saved),
        "frames": saved,
        "meta": meta_obj,
    }
    has_poses = False
    if poses:
        try:
            poses_obj = _json.loads(poses)
            if isinstance(poses_obj, dict) and poses_obj.get("images"):
                # M2 护栏：结构/数值/距离一致性校验（不通过则 422 并清理落盘目录）
                _ok, _issues, _warns, _pstats = _validate_poses_obj(poses_obj, _rig_radius)
                record["pose_validation"] = {
                    "ok": bool(_ok), "issues": _issues, "warnings": _warns, **(_pstats or {}),
                }
                if not _ok:
                    shutil.rmtree(dest, ignore_errors=True)
                    raise HTTPException(
                        status_code=422,
                        detail="位姿校验未通过：" + "；".join(_issues),
                    )
                (dest / "poses.json").write_text(_json.dumps(poses_obj, ensure_ascii=False), encoding="utf-8")
                has_poses = True
                record["pose_source"] = "poses_json"
                record["target_distance"] = (_pstats or {}).get("distance_median")
        except HTTPException:
            raise  # ★ 必须放前面：否则被下面的 except Exception 吞掉，护栏失效
        except Exception as _pe:
            print(f"[WARN] poses 解析失败，按无位姿处理: {_pe}")
            has_poses = False
    record["has_poses"] = has_poses
    (dest / "meta.json").write_text(_json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")

    artifact_sha, manifest_sha, record = capture_svc.hash_import_package(dest, record)
    (dest / "meta.json").write_text(_json.dumps(record, ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        session, _created = await capture_svc.create_session(
            db,
            user_id=user_id,
            import_uid=uid,
            destination=dest,
            record=record,
            profile_id=profile_id,
            model_key=model_key,
            family_key=family_key,
            capture_token=capture_token,
            artifact_sha256=artifact_sha,
            manifest_sha256=manifest_sha,
        )
    except ValueError as exc:
        shutil.rmtree(dest, ignore_errors=True)
        raise HTTPException(status_code=409, detail=str(exc)) from exc
    if session.import_uid != uid:
        shutil.rmtree(dest, ignore_errors=True)
        old_meta = _import_dir(session.import_uid) / "meta.json"
        if not old_meta.is_file():
            raise HTTPException(
                status_code=409,
                detail="相同内容对应的旧导入包已清理，请重新录制或更换 capture_token",
            )
        old_record = _json.loads(old_meta.read_text(encoding="utf-8"))
        return _import_response(session.import_uid, old_record, session)
    return _import_response(uid, record, session)


async def _owned_import_record(uid: str, current_user: User, db: AsyncSession):
    import json as _json
    from app.services import capture_session as capture_svc

    d = _import_dir(uid)
    meta_file = d / "meta.json"
    if not meta_file.exists():
        raise HTTPException(status_code=404, detail="导入包不存在或已清理")
    record = _json.loads(meta_file.read_text(encoding="utf-8"))
    session = await capture_svc.by_import(db, uid)
    is_admin = getattr(current_user, "role", "") == "admin"
    if session is not None:
        if session.created_by != str(current_user.id) and not is_admin:
            raise HTTPException(status_code=404, detail="导入包不存在或已清理")
        return record, session, d
    owner = str(record.get("user_id") or "")
    if not is_admin and (not owner or owner != str(current_user.id)):
        raise HTTPException(status_code=404, detail="导入包不存在或已清理")
    return record, None, d


_EXPORT_DIR = OPENSLAT_DIR / "_exports"


def _zip_dir(dest: Path, arc_root: str, zp: Path) -> None:
    """打包导入包（带 mtime 缓存，素材不变则不重复压缩）。"""
    _EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    newest = max((p.stat().st_mtime for p in dest.rglob("*") if p.is_file()), default=0)
    if zp.is_file() and zp.stat().st_mtime >= newest:
        return
    tmp = zp.with_suffix(".tmp")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
        for p in dest.rglob("*"):
            if p.is_file():
                z.write(p, arcname=f"{arc_root}/{p.relative_to(dest).as_posix()}")
    tmp.replace(zp)


@router.get("/opensplat/imports/export")
async def opensplat_imports_export(
    profile_id: str = "",
    model_key: str = "",
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """一键下载：该档案下全部动作包打成单个 ZIP（每包一个目录）。"""
    from app.models.orbit_capture import OrbitCaptureSession, OrbitCaptureProfile
    from sqlalchemy import select as _sel

    prof = await db.get(OrbitCaptureProfile, profile_id) if profile_id else None
    if profile_id and prof is None:
        raise HTTPException(status_code=404, detail="录制档案不存在")
    if prof is not None and prof.created_by != str(current_user.id) and getattr(current_user, "role", "") != "admin":
        raise HTTPException(status_code=404, detail="录制档案不存在")

    _n = _norm_model_key

    pkeys = []
    if prof is not None:
        pkeys = [_n(prof.model_key.split("/")[-1].rsplit(".", 1)[0]), _n(prof.model_name or "")]
    if model_key:
        pkeys.append(_n(model_key.split("/")[-1].rsplit(".", 1)[0]))
    pkeys = [k for k in dict.fromkeys(pkeys) if len(k) >= 3]
    if not pkeys:
        raise HTTPException(status_code=400, detail="档案缺少模型标识")

    rows = (await db.execute(
        _sel(OrbitCaptureSession).order_by(OrbitCaptureSession.created_at)
    )).scalars().all()
    dests = []
    for s in rows:
        if getattr(current_user, "role", "") != "admin" and str(getattr(s, "created_by", "") or "") != str(current_user.id):
            continue
        if s.status == "failed":
            continue
        matched = bool(profile_id and s.profile_id == profile_id)
        if not matched:
            sk = _n(s.model_key) or _n(s.family_key)
            matched = bool(sk and any(k in sk or sk in k for k in pkeys))
        if not matched:
            continue
        d = _import_dir(s.import_uid)
        if d.is_dir():
            dests.append((s.import_uid, d))
    if not dests:
        raise HTTPException(status_code=404, detail="没有可下载的动作包")

    label = (prof.model_name if prof is not None and prof.model_name else model_key) or "imports"
    key = re.sub(r"[^0-9A-Za-z_.-]", "_", label)
    zp = _EXPORT_DIR / f"export_{key}.zip"
    _EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    newest = max((p.stat().st_mtime for _, d in dests for p in d.rglob("*") if p.is_file()), default=0)
    if not zp.is_file() or zp.stat().st_mtime < newest:
        tmp = zp.with_suffix(".tmp")
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as z:
            for uid, d in dests:
                for p in d.rglob("*"):
                    if p.is_file():
                        z.write(p, arcname=f"{uid}/{p.relative_to(d).as_posix()}")
        tmp.replace(zp)
        sig_path.write_text(sig, encoding="utf-8")
    return FileResponse(zp, filename=zp.name, media_type="application/zip")


@router.get("/opensplat/imports/{uid}/download")
async def opensplat_import_download(
    uid: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """下载单个动作包（images/poses/meta 原样打包）。"""
    _record, _session, dest = await _owned_import_record(uid, current_user, db)
    if not dest.is_dir():
        raise HTTPException(status_code=404, detail="导入包不存在")
    zp = _EXPORT_DIR / f"{uid}.zip"
    _zip_dir(dest, uid, zp)
    return FileResponse(zp, filename=f"{uid}.zip", media_type="application/zip")


async def _profile_sessions(db, profile_id: str, model_key: str, current_user) -> list:
    """档案 → 匹配的采集会话（与动作包导出一致：profile_id 优先，模型标识兜底）。"""
    from app.models.orbit_capture import OrbitCaptureSession, OrbitCaptureProfile
    from sqlalchemy import select as _sel

    prof = await db.get(OrbitCaptureProfile, profile_id) if profile_id else None
    if profile_id and prof is None:
        raise HTTPException(status_code=404, detail="录制档案不存在")
    if prof is not None and prof.created_by != str(current_user.id) and getattr(current_user, "role", "") != "admin":
        raise HTTPException(status_code=404, detail="录制档案不存在")

    _n = _norm_model_key

    pkeys = []
    if prof is not None:
        pkeys = [_n(prof.model_key.split("/")[-1].rsplit(".", 1)[0]), _n(prof.model_name or "")]
    if model_key:
        pkeys.append(_n(model_key.split("/")[-1].rsplit(".", 1)[0]))
    pkeys = [k for k in dict.fromkeys(pkeys) if len(k) >= 3]
    if not pkeys:
        raise HTTPException(status_code=400, detail="档案缺少模型标识")

    rows = (await db.execute(
        _sel(OrbitCaptureSession).order_by(OrbitCaptureSession.created_at)
    )).scalars().all()
    from app.models.dev_knowledge import DevModelRun as _DMR
    out = []
    for s in rows:
        if s.status == "failed":
            # 防御：失败的重跑不能抹掉已完成成品；只要该导入有 completed 履历，仍纳入档案/导出
            _done = (await db.execute(
                _sel(_DMR).where(_DMR.import_uid == s.import_uid, _DMR.status == "completed")
            )).scalars().first()
            if _done is None:
                continue
        matched = bool(profile_id and s.profile_id == profile_id)
        if not matched:
            sk = _n(s.model_key) or _n(s.family_key)
            matched = bool(sk and any(k in sk or sk in k for k in pkeys))
        if matched:
            out.append(s)
    return out


def _best_run(runs):
    best = None
    for r in runs:
        snap = r.snapshot_json or {}
        step = int((snap.get("params") or {}).get("final_step") or 0)
        key = (step, str(r.finished_at or r.created_at or ""))
        if best is None or key > best[0]:
            best = (key, r)
    return best[1] if best else None


@router.get("/opensplat/models/export")
async def opensplat_models_export(
    profile_id: str = "",
    model_key: str = "",
    version: str = "",
    official: bool = False,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """一键下载已训练成品；official=true 时按 web4D 4DGS 交付规范输出。"""
    import csv as _csv
    import io as _io
    from sqlalchemy import select as _sel
    from app.models.dev_knowledge import DevModelRun
    from app.services.training_label import build_display_name
    from app.services.delivery_resample import official_target_count, resample_indices

    _norm = _norm_model_key

    sessions = await _profile_sessions(db, profile_id, model_key, current_user)
    if not sessions:
        raise HTTPException(status_code=404, detail="档案下没有动作包")

    def _manifest_version(sess) -> str:
        mj = getattr(sess, "manifest_json", None) or {}
        if isinstance(mj, str):
            try:
                mj = json.loads(mj)
            except Exception:
                mj = {}
        return str((mj or {}).get("version") or "未标注")

    selected_version = (version or "").strip()
    if selected_version and selected_version != "全部":
        sessions = [s for s in sessions if _manifest_version(s) == selected_version]
        if not sessions:
            raise HTTPException(status_code=404, detail=f"版本 {selected_version} 下没有动作包")

    from app.models.orbit_capture import OrbitCaptureProfile
    prof = await db.get(OrbitCaptureProfile, profile_id) if profile_id else None
    _override = ""
    if prof is not None:
        _pn, _pk = _norm(prof.model_name or ""), _norm(prof.model_key.split("/")[-1].rsplit(".", 1)[0])
        if _pn and _pk and (_pn in _pk or _pk in _pn):
            _override = prof.model_name or ""

    rows = []
    for s in sessions:
        runs = (await db.execute(
            _sel(DevModelRun).where(
                DevModelRun.import_uid == s.import_uid,
                DevModelRun.status == "completed",
            )
        )).scalars().all()
        r = _best_run(runs)
        if r is None:
            continue
        ply = OPENSLAT_DIR / f"{r.uid}.ply"
        if not ply.is_file():
            continue
        mp = OPENSLAT_DIR / f"{r.uid}.meta.json"
        meta = {}
        if mp.is_file():
            try:
                meta = json.loads(mp.read_text(encoding="utf-8"))
            except Exception:
                meta = {}
        hold = meta.get("holdout_eval") or {}
        poster = OPENSLAT_DIR / "_imports" / s.import_uid / "images" / "cam_00.png"
        mj = getattr(s, "manifest_json", None) or {}
        if isinstance(mj, str):
            try:
                mj = json.loads(mj)
            except Exception:
                mj = {}
        rows.append({
            "uid": r.uid,
            "import_uid": s.import_uid,
            "moment": int(mj.get("moment") or 0),
            "clip": str(mj.get("clip") or mj.get("action") or ""),
            "version": _manifest_version(s),
            "display_name": build_display_name(r.uid, meta, s, _override),
            "final_step": meta.get("final_step"),
            "psnr": hold.get("psnr"),
            "ssim": hold.get("ssim"),
            "gauss": r.gaussians,
            "ply": ply,
            "meta": mp if mp.is_file() else None,
            "poster": poster if poster.is_file() else None,
        })
    if not rows:
        raise HTTPException(status_code=404, detail="没有可下载的已训练成品")
    rows.sort(key=lambda r: int(r.get("moment") or 0))
    if official:
        # ★ 3D/4D 版本区分护栏（2026-12-08）：4D 交付包只属于 4DGS 时序录制。
        #   静态模型没有 4D 包——防止把单帧 3D 成品伪装成 time_* 时序包污染交付。
        _sum = (prof.summary or {}) if (prof is not None and isinstance(prof.summary, dict)) else {}
        _mode = str(_sum.get("mode") or "")
        if _mode == "3dgs" or (
            _mode != "4dgs"
            and all(not str(r.get("clip") or "") and int(r.get("moment") or 0) == 0 for r in rows)
        ):
            raise HTTPException(
                status_code=400,
                detail="该档案是 3D 静态录制，没有 4D 交付包（4D 包仅用于 4DGS 时序录制）；请用普通成品导出",
            )
        versions = {str(r.get("version") or "") for r in rows}
        clips = {str(r.get("clip") or "") for r in rows if str(r.get("clip") or "")}
        if len(versions) != 1 or len(clips) != 1:
            raise HTTPException(status_code=400, detail="4D 交付包要求单个版本、单个动作；请先选中具体版本")
        ver = re.sub(r"[-_]?12fps$", "", re.sub(r"[^0-9A-Za-z_-]", "", next(iter(versions))), flags=re.I) or "V0"
        action = re.sub(r"[^0-9A-Za-z_-]", "", next(iter(clips))) or "Action"
        base = (prof.model_name if prof is not None and prof.model_name else "") or model_key.split("/")[-1]
        base = re.sub(r"\.(glb|gltf)$", "", base, flags=re.I)
        base = re.sub(r"[^0-9A-Za-z_-]", "", base) or "Model"
        model_name = base if ver and re.search(rf"(^|-){re.escape(ver)}$", base, re.I) else f"{base}-{ver}"
        count = len(rows)
        if count not in (13, 25, 49, 97):
            # 12fps 交付只接受 13/25/49/97；1s 采 15 时刻等非标准帧数按时间等间隔降采样
            dur = None
            for _s in sessions:
                _mj = getattr(_s, "manifest_json", None) or {}
                if isinstance(_mj, str):
                    try:
                        _mj = json.loads(_mj)
                    except Exception:
                        _mj = {}
                _rig = (_mj or {}).get("rig") or {}
                _mot = (_mj or {}).get("motion") or {}
                for _v in (_rig.get("duration_sec"), _mot.get("clip_duration_sec"), (_mj or {}).get("duration_sec")):
                    if isinstance(_v, (int, float)) and _v > 0:
                        dur = float(_v)
                        break
                if dur is not None:
                    break
            target = official_target_count(dur)
            if target and count > target:
                idx = resample_indices(count, target)
                if idx:
                    rows = [rows[i] for i in idx]
                    count = target
            if count not in (13, 25, 49, 97):
                raise HTTPException(status_code=400, detail=f"{count} 帧无法无损降到 12fps 交付帧数（13/25/49/97）；请按 12fps 或 24fps 补采")
        _EXPORT_DIR.mkdir(parents=True, exist_ok=True)
        zp = _EXPORT_DIR / f"4dgs_{model_name}_{action}_12fps.zip"
        tmp = zp.with_suffix(".tmp")
        folder = f"{model_name}_{action}_12fps"
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_STORED) as z:
            for index, r in enumerate(rows):
                z.write(r["ply"], arcname=f"{model_name}/{folder}/time_{index:05d}.ply")
        tmp.replace(zp)
        return FileResponse(zp, filename=zp.name, media_type="application/zip")
    # 固定顺序：按显示名（模型·动作/版本·时刻…），并写序号前缀，保证每个动作/切片一一对应
    rows.sort(key=lambda r: str(r.get("display_name") or r.get("uid")))

    # 3D/4D 标识：档案声明优先，缺失时按切片语义推断（有 clip/moment = 时序）
    _sum = (prof.summary or {}) if (prof is not None and isinstance(prof.summary, dict)) else {}
    _mode = str(_sum.get("mode") or "")
    if not _mode:
        _mode = "4dgs" if any(str(r.get("clip") or "") or int(r.get("moment") or 0) for r in rows) else "3dgs"
    _mode_label = {"4dgs": "4DGS 时序", "3dgs": "3DGS 静态"}.get(_mode, _mode)

    label = (prof.model_name if prof is not None and prof.model_name else model_key) or "models"
    key = re.sub(r"[^0-9A-Za-z_.-]", "_", label)
    vkey = re.sub(r"[^0-9A-Za-z_.-]", "_", selected_version or "all")
    zp = _EXPORT_DIR / f"models_export_{key}_{vkey}.zip"
    _EXPORT_DIR.mkdir(parents=True, exist_ok=True)
    newest = max([p.stat().st_mtime for r in rows for p in (r["ply"], r["meta"], r["poster"]) if p is not None], default=0)
    sig = "\n".join(f"{i}:{r['uid']}:{r['import_uid']}" for i, r in enumerate(rows, 1))
    sig_path = zp.with_suffix(".sig")
    stale = (not zp.is_file()) or zp.stat().st_mtime < newest or (not sig_path.is_file()) or sig_path.read_text(encoding="utf-8") != sig
    if stale:
        tmp = zp.with_suffix(".tmp")
        with zipfile.ZipFile(tmp, "w", zipfile.ZIP_STORED) as z:
            manifest = _io.StringIO()
            w = _csv.writer(manifest)
            w.writerow(["mode", "version", "display_name", "run_uid", "import_uid", "final_step", "psnr", "ssim", "gaussians", "file", "poster"])
            for idx, r in enumerate(rows, 1):
                safe = re.sub(r'[\\/:*?"<>|]', "_", r["display_name"])[:80]
                base = f"{idx:02d}_{safe}__{r['uid']}"
                z.write(r["ply"], arcname=f"{key}/{base}.ply")
                if r["meta"] is not None:
                    z.write(r["meta"], arcname=f"{key}/{base}.meta.json")
                poster_arc = ""
                if r["poster"] is not None:
                    poster_arc = f"posters/{base}.png"
                    z.write(r["poster"], arcname=f"{key}/{poster_arc}")
                w.writerow([_mode_label, selected_version or "全部", r["display_name"], r["uid"], r["import_uid"], r["final_step"],
                            r["psnr"], r["ssim"], r["gauss"], f"{base}.ply", poster_arc])
            z.writestr(f"{key}/manifest.csv", manifest.getvalue())
            readme = chr(10).join([
                f"模型: {label}",
                f"录制模式: {_mode_label}（{_mode}）",
                f"版本: {selected_version or '全部版本'}",
                f"切片数: {len(rows)}",
                "",
                "每个 PLY = 该版本的一个时刻切片（一个版本通常 4 片）。",
                "文件名 01_...__<run_uid>.ply 中的 run_uid 与页面卡片预览的模型 uid 一致；",
                "manifest.csv 列出 mode / version / display_name / run_uid / import_uid / PSNR。",
                "选择某个版本下载时，本包只包含该版本的切片。",
                "",
            ])
            z.writestr(f"{key}/README.txt", readme.encode("utf-8"))
        tmp.replace(zp)
        sig_path.write_text(sig, encoding="utf-8")
    return FileResponse(zp, filename=zp.name, media_type="application/zip")


@router.get("/opensplat/models/{uid}/download")
async def opensplat_model_download(
    uid: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """下载单个已训练成品（PLY，文件名取展示名）。"""
    from sqlalchemy import select as _sel
    from app.models.dev_knowledge import DevModelRun
    from app.services.training_label import build_display_name
    from app.models.orbit_capture import OrbitCaptureSession

    runs = (await db.execute(_sel(DevModelRun).where(DevModelRun.uid == uid))).scalars().all()
    r = runs[0] if runs else None
    if r is None:
        raise HTTPException(status_code=404, detail="模型不存在")
    sess = (await db.execute(
        _sel(OrbitCaptureSession).where(OrbitCaptureSession.import_uid == r.import_uid)
    )).scalars().first()
    if sess is not None and getattr(current_user, "role", "") != "admin" and str(sess.user_id) != str(current_user.id):
        raise HTTPException(status_code=404, detail="模型不存在或无权访问")
    ply = OPENSLAT_DIR / f"{uid}.ply"
    if not ply.is_file():
        raise HTTPException(status_code=404, detail="模型文件不存在")
    mp = OPENSLAT_DIR / f"{uid}.meta.json"
    meta = {}
    if mp.is_file():
        try:
            meta = json.loads(mp.read_text(encoding="utf-8"))
        except Exception:
            meta = {}
    name = build_display_name(uid, meta, sess, "")
    safe = re.sub(r'[\\/:*?"<>|]', "_", name)[:80] or uid
    return FileResponse(ply, filename=f"{safe}.ply", media_type="application/octet-stream")



@router.get("/opensplat/imports/{uid}")
async def opensplat_import_list(
    uid: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    """列出一个导入包的帧（供生成页 ?frames=orbit_xxx 直接消费）。"""
    record, session, _d = await _owned_import_record(uid, current_user, db)
    return _import_response(uid, record, session)


@router.get("/opensplat/imports/{uid}/frames/{filename}")
async def opensplat_import_frame(
    uid: str,
    filename: str,
    current_user: User = Depends(get_current_user),
    db: AsyncSession = Depends(get_db),
):
    _record, _session, d = await _owned_import_record(uid, current_user, db)
    safe = Path(filename).name
    fp = (d / "images" / safe)
    if not fp.exists() or not fp.is_file():
        raise HTTPException(status_code=404, detail="帧不存在")
    return FileResponse(fp)


# ══════════════════════════════════════════════════════════════════════════
# M5 训练参数档案查询（2026-12-08）
# 目的：后台能直接回答「这类模型历史上怎么训的 / 这个成品为什么达标 / 换脚本影响面 /
#       哪组参数最适合这类素材」，而不必人工翻 meta.json。
# 数据源：models/opensplat/<uid>.meta.json 的 L1~L5 分组（M1 写入），
#        以 mtime 失效的内存缓存降低扫描成本（约 220 个文件 / 60s）。
# ══════════════════════════════════════════════════════════════════════════
_TRAIN_ROWS_CACHE: dict = {"t": 0.0, "rows": []}
_TRAIN_ROWS_TTL = 60.0


def _load_training_rows(force: bool = False) -> list[dict]:
    """扫描训练 meta，返回精简行（列表用）。缓存 60s。"""
    now = __import__("time").time()
    if not force and _TRAIN_ROWS_CACHE["rows"] and now - _TRAIN_ROWS_CACHE["t"] < _TRAIN_ROWS_TTL:
        return _TRAIN_ROWS_CACHE["rows"]
    rows: list[dict] = []
    try:
        for p in sorted(OPENSLAT_DIR.glob("*.meta.json")):
            uid = p.name[: -len(".meta.json")]
            try:
                d = json.loads(p.read_text(encoding="utf-8"))  # 模块级 import json（_json 是函数内局部别名）
            except Exception:
                continue
            l1 = d.get("l1_capture") or {}
            l2 = d.get("l2_import") or {}
            l3 = d.get("l3_train") or {}
            l4 = d.get("l4_result") or {}
            l5 = d.get("l5_env") or {}
            hold = d.get("holdout_eval") or {}
            scripts = l3.get("scripts") or {}
            gate = None
            if hold.get("psnr") is not None:
                gate = "pass" if (float(hold.get("psnr") or 0) >= 27 and float(hold.get("ssim") or 0) >= 0.93) else "block"
            rows.append({
                "uid": uid,
                "status": d.get("status") or ("completed" if d.get("final_step") else "unknown"),
                "frame_count": l2.get("frame_count") or d.get("image_count"),
                "pose_source": l2.get("pose_source"),
                "target_distance": l2.get("target_distance_min"),
                "fov_vertical_deg": l2.get("fov_vertical_deg"),
                "has_points_seed": l2.get("has_points_seed"),
                "seed_points": l2.get("seed_points"),
                "iters": l3.get("iters") or d.get("iters"),
                "res": l3.get("res"),
                "densify_until": l3.get("densify_until"),
                "seed_mode": l3.get("seed_mode"),
                "driver_sha8": ((scripts.get("driver") or {}).get("sha256") or "")[:8] or None,
                "shape_kind": l1.get("shape_kind"),
                # 3D/4D 录制模式区分（用户铁律：一眼区分 3D 静态 / 4D 时序）
                "rec_mode": l1.get("rec_mode"),
                "rig_camera_count": l1.get("rig_camera_count"),
                "rig_radius_m": l1.get("rig_radius_m"),
                # 提升维度主轴：录制版本（每次录制 +1）+ 模型标识
                "profile_version": l1.get("profile_version"),
                "model_key": l1.get("model_key"),
                "psnr": hold.get("psnr"),
                "ssim": hold.get("ssim"),
                "psnr_full": hold.get("psnr_full"),
                "vertices": (d.get("quality") or {}).get("vertices"),
                "gate": gate,
                "provenance_complete": d.get("provenance_complete"),
                "peak_rss_mb": l5.get("peak_rss_mb"),
                # 时效可信度：回填记录的 mtime 是回填时刻而非训练时刻（评分 D5 需区分）
                "backfilled": bool(l5.get("backfilled")),
                "densify_peak": l4.get("densify_peak"),
            })
    except Exception as e:
        logger.warning(f"[TrainingRecords] 扫描 meta 失败: {e}")
    _TRAIN_ROWS_CACHE.update({"t": now, "rows": rows})
    return rows


@router.get("/training/records")
async def training_records(
    limit: int = 50,
    offset: int = 0,
    shape: str = "",
    rec_mode: str = "",
    frames_min: int = 0,
    frames_max: int = 0,
    pose_source: str = "",
    driver_sha: str = "",
    gate: str = "",
    complete_only: bool = False,
    refresh: bool = False,
    current_user: User = Depends(get_current_user),
):
    """训练参数档案列表（可按形状/3D4D/帧数/位姿来源/脚本版本/门禁筛选）。"""
    rows = _load_training_rows(force=refresh)
    out = [r for r in rows
           if (not shape or (r.get("shape_kind") or "") == shape)
           and (not rec_mode or (r.get("rec_mode") or "") == rec_mode)
           and (not frames_min or (r.get("frame_count") or 0) >= frames_min)
           and (not frames_max or (r.get("frame_count") or 0) <= frames_max)
           and (not pose_source or (r.get("pose_source") or "") == pose_source)
           and (not driver_sha or (r.get("driver_sha8") or "") == driver_sha)
           and (not gate or (r.get("gate") or "") == gate)
           and (not complete_only or bool(r.get("provenance_complete")))]
    out.sort(key=lambda x: (x.get("gate") == "pass", x.get("psnr") or 0), reverse=True)
    return {"total": len(out), "items": out[offset: offset + max(1, limit)]}


@router.get("/training/records/{uid}/provenance")
async def training_record_provenance(uid: str, current_user: User = Depends(get_current_user)):
    """单个成品的全链路档案（L1~L5 + 脚本指纹 + 曲线位置）。"""
    import re as _re2
    if not _re2.fullmatch(r"[0-9A-Za-z_.-]{3,80}", uid or ""):
        raise HTTPException(status_code=400, detail="非法 uid")
    p = OPENSLAT_DIR / f"{uid}.meta.json"
    if not p.is_file():
        raise HTTPException(status_code=404, detail="训练记录不存在")
    try:
        d = json.loads(p.read_text(encoding="utf-8"))  # 模块级 json
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"记录解析失败: {e}") from e
    return {
        "uid": uid,
        "provenance_complete": d.get("provenance_complete"),
        "l1_capture": d.get("l1_capture") or {},
        "l2_import": d.get("l2_import") or {},
        "l3_train": d.get("l3_train") or {},
        "l4_result": d.get("l4_result") or {},
        "l5_env": d.get("l5_env") or {},
        "provenance": d.get("provenance") or {},
        "holdout_eval": d.get("holdout_eval") or {},
        "quality": d.get("quality") or {},
        "telemetry": d.get("telemetry") or {},
        "missing_hint": [
            k for k in ("l1_capture", "l2_import", "l3_train", "l4_result", "l5_env")
            if not d.get(k)
        ],
    }


@router.get("/training/scripts")
async def training_scripts(current_user: User = Depends(get_current_user)):
    """脚本版本清单：每个 driver sha 产出多少模型、平均 PSNR、达标率。"""
    rows = _load_training_rows()
    agg: dict[str, dict] = {}
    for r in rows:
        sha = r.get("driver_sha8") or "(未记录)"
        a = agg.setdefault(sha, {"driver_sha8": sha, "count": 0, "psnr_sum": 0.0, "psnr_n": 0,
                                 "pass": 0, "fail": 0, "frames_max": 0})
        a["count"] += 1
        if isinstance(r.get("psnr"), (int, float)):
            a["psnr_sum"] += float(r["psnr"])
            a["psnr_n"] += 1
        if r.get("gate") == "pass":
            a["pass"] += 1
        elif r.get("gate") == "block":
            a["fail"] += 1
        a["frames_max"] = max(a["frames_max"], int(r.get("frame_count") or 0))
    items = []
    for a in agg.values():
        items.append({
            "driver_sha8": a["driver_sha8"],
            "count": a["count"],
            "psnr_avg": round(a["psnr_sum"] / a["psnr_n"], 2) if a["psnr_n"] else None,
            "gate_pass": a["pass"],
            "gate_block": a["fail"],
            "frames_max": a["frames_max"],
        })
    items.sort(key=lambda x: x["count"], reverse=True)
    return {"total": len(items), "items": items}


@router.get("/training/params-matrix")
async def training_params_matrix(
    group: str = "frames",
    current_user: User = Depends(get_current_user),
):
    """参数分组统计：哪组参数最适合这类素材（PSNR 中位 / 达标率）。"""
    rows = [r for r in _load_training_rows() if isinstance(r.get("psnr"), (int, float))]
    def key_of(r: dict) -> str:
        if group == "res":
            return f"res={r.get('res') or '?'}"
        if group == "densify":
            return f"densify={r.get('densify_until') or '?'}"
        if group == "iters":
            return f"iters={r.get('iters') or '?'}"
        if group == "pose_source":
            return f"pose={r.get('pose_source') or '?'}"
        if group == "shape":
            return f"shape={r.get('shape_kind') or '?'}"
        if group == "mode":
            m = str(r.get("rec_mode") or "?")
            return f"{'4D时序' if m == '4dgs' else ('3D静态' if m == '3dgs' else m)}"
        if group == "version":
            v = r.get("profile_version")
            return f"v{v}" if v is not None else "v未记录"
        if group == "combo":
            # 提升维度核心：位姿 × densify × 步数 × 帧数 的组合效果
            f = int(r.get("frame_count") or 0)
            fb = "≤24" if f <= 24 else ("25-48" if f <= 48 else ("49-113" if f <= 113 else ">113"))
            return (f"pose={r.get('pose_source') or '?'} · dens={r.get('densify_until') or '?'} "
                    f"· iters={r.get('iters') or '?'} · frames{fb}")
        # 默认按帧数分档
        f = int(r.get("frame_count") or 0)
        if f <= 24:
            return "frames≤24"
        if f <= 48:
            return "frames 25-48"
        if f <= 96:
            return "frames 49-96"
        if f <= 113:
            return "frames 97-113"
        return "frames>113"
    buckets: dict[str, list] = {}
    for r in rows:
        buckets.setdefault(key_of(r), []).append(r)
    items = []
    for k, arr in buckets.items():
        ps = sorted(float(x["psnr"]) for x in arr)
        ss = sorted(float(x["ssim"]) for x in arr if isinstance(x.get("ssim"), (int, float)))
        n = len(ps)
        items.append({
            "group": k,
            "count": n,
            "psnr_median": round(ps[n // 2], 2) if n else None,
            "psnr_max": round(ps[-1], 2) if n else None,
            "ssim_median": round(ss[len(ss) // 2], 4) if ss else None,
            "gate_pass_rate": round(sum(1 for x in arr if x.get("gate") == "pass") / n, 3) if n else None,
            "sample_uid": (max(arr, key=lambda x: float(x["psnr"])) or {}).get("uid"),
        })
    if group == "combo":
        # 组合维度按「效果优先」排序（中位 PSNR desc，样本≥2 优先），直接回答"该用什么参数"
        items.sort(key=lambda x: ((x["count"] >= 2), x["psnr_median"] or 0), reverse=True)
    else:
        items.sort(key=lambda x: x["count"], reverse=True)
    return {"group_by": group, "total": len(rows), "items": items}
