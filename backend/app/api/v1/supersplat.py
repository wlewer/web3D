"""
SuperSplat 模型下载 - API 路由
"""
import asyncio
import time
from datetime import datetime, timedelta
from fastapi import APIRouter, Depends, HTTPException, Query
from fastapi.responses import JSONResponse, StreamingResponse
from pathlib import Path as _FilePath
from pydantic import BaseModel, Field
from sqlalchemy import select, desc, func, update
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Optional
from loguru import logger

from app.database import get_db
from app.models.supersplat_task import SuperSplatTask
from app.models.user import User
from app.models.model import Model3D
from app.dependencies import require_role
from app.services.supersplat_service import (
    create_task,
    execute_download,
    execute_conversion,
    delete_model_files,
    _pick_cdn,
    _fetch_root_meta,
    _extract_version_from_page,
    check_splat_transform,
    CDN_MIRRORS,
    eg_fetch_detail,
    eg_build_preview,
)

router = APIRouter()

# ★★★ 后台任务强引用注册表（2026-10-12 下载卡死根治）：
#  asyncio 事件循环只持有 Task 的弱引用，asyncio.create_task() 返回值若不保存，
#  任务可能在任意 await 间隙被垃圾回收 ⇒ 下载静默消失（无异常、无日志、事件循环正常）。
_background_tasks: set = set()


def _on_background_done(task: asyncio.Task) -> None:
    """后台任务结束：移除强引用，并把未捕获异常写进日志（不再静默）。"""
    _background_tasks.discard(task)
    if not task.cancelled() and task.exception() is not None:
        logger.error(f"SuperSplat 后台任务异常终止: {task.exception()}")


def _spawn_background(coro) -> asyncio.Task:
    """创建后台下载/转换任务并持有强引用，防止被 GC 回收。"""
    task = asyncio.create_task(coro)
    _background_tasks.add(task)
    task.add_done_callback(_on_background_done)
    return task


# 僵尸自愈节流：前端每 2s 轮询任务列表，自愈若每次都跑 UPDATE 写事务，
# 会与下载进度提交抢 SQLite 写锁 ⇒ 前端"加载任务列表失败"。节流 ≥60s 一次。
_last_zombie_heal: float = 0.0


class DownloadRequest(BaseModel):
    model_id: str = Field(..., description="模型ID（SuperSplat 为十六进制ID；知天下为模型ID）", min_length=1, max_length=64)
    version: int = Field(0, ge=0, description="模型版本号；0=自动探测(推荐)，1/2/3=指定版本优先（探测失败再回退）")
    title: Optional[str] = Field(None, max_length=256, description="自定义标题")
    # ★ 来源平台（2026-10-12 多平台下载）：supersplat=原 SuperSplat CDN；explorerglobal=知天下
    platform: str = Field("supersplat", description="来源平台: supersplat / explorerglobal")


class ResolveRequest(BaseModel):
    url: str = Field(..., description="SuperSplat 模型链接或纯ID", min_length=1, max_length=2048)


class UpdateTaskRequest(BaseModel):
    title: Optional[str] = Field(None, max_length=256, description="模型标题")
    remark: Optional[str] = Field(None, max_length=512, description="备注")


class TaskResponse(BaseModel):
    id: str
    model_id: str
    title: str
    status: str
    progress: int
    message: Optional[str]
    gaussian_count: Optional[int]
    compressed_size: Optional[float]
    ply_size: Optional[float]
    ply_path: Optional[str]
    error_detail: Optional[str]
    imported: bool = False
    imported_model_id: Optional[str] = None
    created_at: Optional[str]
    updated_at: Optional[str]


@router.post("/supersplat/download", summary="提交 SuperSplat 模型下载任务")
async def start_download(
    body: DownloadRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    提交模型下载任务（异步执行）
    - 从 CloudFront CDN 下载模型分片文件
    - 自动转换为标准 PLY 格式
    """
    # 检查是否已存在
    result = await db.execute(
        select(SuperSplatTask).where(SuperSplatTask.model_id == body.model_id).limit(1)
    )
    existing = result.scalar_one_or_none()
    if existing and existing.status in ("pending", "downloading", "converting"):
        return {"task": existing.to_dict(), "message": "该模型已有进行中的任务"}

    task = await create_task(db, body.model_id, body.version, body.title, body.platform)

    # 后台执行下载（★ 强引用防 GC 静默回收）
    _spawn_background(execute_download(db, task.id))

    return {"task": task.to_dict(), "message": "下载任务已提交"}


@router.get("/supersplat/tasks", summary="获取下载任务列表")
async def list_tasks(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
    status: Optional[str] = Query(None, description="筛选状态"),
    page: int = Query(1, ge=1),
    page_size: int = Query(20, ge=1, le=100),
):
    """获取所有下载任务，支持分页和状态筛选"""
    # ★★★ 僵尸任务自愈（2026-10-12）：后台下载协程可能因进程重启/被 GC 而静默消失，
    #  「进行中」状态超过 20 分钟无 updated_at 进展 ⇒ 判定协程已死
    #  （阈值须大于单文件最坏耗时：300s 超时×重试+退避 ≈ 15 分钟，10 分钟会误杀慢速下载），
    #  标记失败并给出可执行出路；否则 start_download 会被僵尸永久挡住（"已有进行中的任务"）。
    #  ★ 性能：节流 ≥60s 一次，且先用只读 SELECT 探测、确有僵尸才跑 UPDATE 写事务
    #  （此前每次轮询都写 ⇒ 与下载进度提交抢 SQLite 写锁 ⇒ "加载任务列表失败"）。
    #  ★ 排队豁免：串行队列里等锁的任务 updated_at 长期不刷新，会被误判 ⇒ 不得自愈。
    global _last_zombie_heal
    now_mono = time.monotonic()
    if now_mono - _last_zombie_heal > 60:
        _last_zombie_heal = now_mono
        stale_cut = datetime.utcnow() - timedelta(minutes=20)
        stale_cnt = (
            await db.execute(
                select(func.count())
                .select_from(SuperSplatTask)
                .where(SuperSplatTask.status.in_(("pending", "downloading", "converting")))
                .where(SuperSplatTask.updated_at < stale_cut)
                .where(SuperSplatTask.message.notlike("%排队等待中%"))
            )
        ).scalar()
        if stale_cnt:
            await db.execute(
                update(SuperSplatTask)
                .where(SuperSplatTask.status.in_(("pending", "downloading", "converting")))
                .where(SuperSplatTask.updated_at < stale_cut)
                .where(SuperSplatTask.message.notlike("%排队等待中%"))
                .values(
                    status="failed",
                    message="下载中断（服务重启或后台任务停止），请重新下载，已完成的分片会自动跳过",
                )
            )
            await db.commit()
            logger.info(f"僵尸下载任务自愈: {stale_cnt} 条已标记失败")

    # 子查询：每个 model_id 取 latest
    from sqlalchemy import and_
    latest_subq = (
        select(
            SuperSplatTask.model_id,
            func.max(SuperSplatTask.created_at).label("max_created"),
        )
        .group_by(SuperSplatTask.model_id)
        .subquery()
    )

    query = (
        select(SuperSplatTask)
        .join(
            latest_subq,
            and_(
                SuperSplatTask.model_id == latest_subq.c.model_id,
                SuperSplatTask.created_at == latest_subq.c.max_created,
            ),
        )
    )

    if status:
        query = query.where(SuperSplatTask.status == status)

    query = query.order_by(desc(SuperSplatTask.created_at))

    # 总数（去重后）
    count_subq = (
        select(SuperSplatTask.model_id)
        .join(
            latest_subq,
            and_(
                SuperSplatTask.model_id == latest_subq.c.model_id,
                SuperSplatTask.created_at == latest_subq.c.max_created,
            ),
        )
    )
    if status:
        count_subq = count_subq.where(SuperSplatTask.status == status)
    count_query = select(func.count()).select_from(count_subq.subquery())
    total_result = await db.execute(count_query)
    total = total_result.scalar()

    # 分页
    offset = (page - 1) * page_size
    result = await db.execute(query.offset(offset).limit(page_size))
    tasks = result.scalars().all()

    return {
        "items": [t.to_dict() for t in tasks],
        "total": total,
        "page": page,
        "page_size": page_size,
    }


@router.get("/supersplat/tasks/{task_id}", summary="获取单个任务详情")
async def get_task(
    task_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    result = await db.execute(select(SuperSplatTask).where(SuperSplatTask.id == task_id))
    task = result.scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    return task.to_dict()


@router.get("/supersplat/tasks/by-model/{model_id}", summary="按模型ID获取任务")
async def get_task_by_model(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    result = await db.execute(
        select(SuperSplatTask)
        .where(SuperSplatTask.model_id == model_id)
        .order_by(desc(SuperSplatTask.created_at))
        .limit(1)
    )
    task = result.scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="未找到该模型的任务")
    return task.to_dict()


@router.delete("/supersplat/models/{model_id}", summary="删除已下载的模型")
async def delete_model(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    ok = await delete_model_files(model_id, db)
    if ok:
        return {"message": f"模型 {model_id} 已删除"}
    else:
        raise HTTPException(status_code=500, detail="删除失败")


@router.post("/supersplat/retry/{model_id}", summary="重试失败的下载任务")
async def retry_task(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """重新提交之前失败的任务"""
    # 查找是否有失败的任务
    result = await db.execute(
        select(SuperSplatTask)
        .where(SuperSplatTask.model_id == model_id)
        .order_by(desc(SuperSplatTask.created_at))
        .limit(1)
    )
    existing = result.scalar_one_or_none()
    if not existing:
        raise HTTPException(status_code=404, detail="未找到该模型的下载记录")

    # ★ 保留自动探测版本（0=auto）：旧写法 `or 1` 会把未探测出版本的自动任务强转 v1，
    #   对仅存在于 v2+ 的模型重试必再 403（版本漂移同类复发点）。
    version = existing.version if existing.version is not None else 1

    # 删除旧任务记录
    from sqlalchemy import delete as sql_delete
    await db.execute(
        sql_delete(SuperSplatTask).where(
            SuperSplatTask.model_id == model_id,
            SuperSplatTask.status == "failed",
        )
    )
    await db.commit()

    # 创建新任务（保留原平台，避免重试后掉回 supersplat）
    task = await create_task(db, model_id, version, existing.title, existing.platform or "supersplat")
    _spawn_background(execute_download(db, task.id))

    return {"task": task.to_dict(), "message": f"模型 {model_id} 重试任务已提交"}


@router.put("/supersplat/tasks/{task_id}", summary="更新下载任务信息")
async def update_task(
    task_id: str,
    body: UpdateTaskRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """更新任务标题/备注"""
    result = await db.execute(select(SuperSplatTask).where(SuperSplatTask.id == task_id))
    task = result.scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")

    if body.title is not None:
        task.title = body.title
    if body.remark is not None:
        task.remark = body.remark
    await db.commit()
    await db.refresh(task)
    return {"task": task.to_dict(), "message": "已更新"}


@router.post("/supersplat/resolve", summary="从任意链接解析模型ID并预览")
async def resolve_url(
    body: ResolveRequest,
    current_user: User = Depends(require_role("admin")),
):
    """
    支持任意 superspl.at 链接格式，自动从中提取模型ID并返回预览信息。
    输入可以是:
    - 纯ID: 85dd3c91
    - 旧URL: https://superspl.at/s?id=30269d18
    - 新URL: https://superspl.at/scene/85dd3c91
    - 任意含模型数据的 superspl.at 页面
    """
    import re as _re
    import urllib.request
    import json
    import urllib.error

    raw = body.url.strip()
    model_id = None
    version = 1

    # 0. 知天下平台（3d.explorerglobal.cn）：提取模型ID并走知天下详情接口
    #    ★ 仅在此分支拦截，其余 SuperSplat 解析逻辑原样保留。
    eg_m = _re.search(r'3d\.explorerglobal\.cn/(?:model|models)/([a-zA-Z0-9_-]+)', raw, _re.IGNORECASE)
    if eg_m:
        eg_id = eg_m.group(1)
        detail = eg_fetch_detail(eg_id)
        if detail is None:
            raise HTTPException(status_code=404, detail="知天下模型不存在或未公开")
        return eg_build_preview(detail, eg_id, resolved_from=raw)

    # 1. 纯ID
    if _re.match(r'^[a-f0-9]{6,32}$', raw, _re.IGNORECASE):
        model_id = raw

    # 2. URL 路径中提取: /scene/xxx, /s/xxx
    if not model_id:
        m = _re.search(r'/(scene|s)/([a-f0-9]{6,32})', raw, _re.IGNORECASE)
        if m:
            model_id = m.group(2)

    # 3. URL 查询参数: ?id=xxx
    if not model_id:
        m = _re.search(r'[?&]id=([a-f0-9]{6,32})', raw, _re.IGNORECASE)
        if m:
            model_id = m.group(1)

    # 4. 以上都失败 → 抓取页面 HTML 提取
    if not model_id and raw.startswith("http"):
        try:
            req = urllib.request.Request(
                raw,
                headers={
                    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36",
                    "Accept": "text/html,*/*",
                }
            )
            with urllib.request.urlopen(req, timeout=15) as resp:
                html = resp.read().decode("utf-8", errors="replace")

            # 尝试多种提取策略
            for pattern in [
                r'["\']id["\']\s*[:=]\s*["\']([a-f0-9]{6,32})["\']',
                r'data-model-id=["\']([a-f0-9]{6,32})["\']',
                r'modelId["\']\s*[:=]\s*["\']([a-f0-9]{6,32})["\']',
                r'/api/(?:scene|model)/([a-f0-9]{6,32})',
                r'/([a-f0-9]{6,32})/v\d+/',
            ]:
                m = _re.search(pattern, html, _re.IGNORECASE)
                if m:
                    model_id = m.group(1)
                    break
        except Exception as e:
            logger.warning(f"抓取页面失败: {e}")

    if not model_id:
        raise HTTPException(status_code=400, detail="无法从此链接中提取模型ID，请检查链接格式")

    # --- 提取成功，验证模型是否存在（双格式回退：meta.json / lod-meta.json） ---
    # ★ 2026-10-14: 优先从场景页 HTML 提取真实 version（og:image 里的 /vN/，最准）；
    #   提取不到再交给 _pick_cdn 自动探测整个版本序列。
    preferred_version = 0
    if raw.startswith("http"):
        pv = _extract_version_from_page(raw, model_id)
        if pv:
            preferred_version = pv
    if not preferred_version:
        pv = _extract_version_from_page(f"https://superspl.at/scene/{model_id}", model_id)
        if pv:
            preferred_version = pv

    cdn, detected_version = _pick_cdn(model_id, preferred_version)
    meta, meta_kind = _fetch_root_meta(model_id, detected_version, cdn)
    if meta is None:
        raise HTTPException(
            status_code=404,
            detail=f"模型 {model_id} 不存在或未公开（meta.json 与 lod-meta.json 均不可得）",
        )

    preview_url = f"https://s3-eu-west-1.amazonaws.com/images.playcanvas.com/splat/{model_id}/v{detected_version}/xl.webp"

    # LOD 八叉树格式：包围盒在 tree.bound；标准格式在 means.mins/maxs
    if meta_kind == "lod":
        bound = meta.get("tree", {}).get("bound", {})
        bounds = {"min": bound.get("min"), "max": bound.get("max")}
    else:
        bounds = {
            "min": meta.get("means", {}).get("mins"),
            "max": meta.get("means", {}).get("maxs"),
        }

    return {
        "success": True,
        "model_id": model_id,
        "version": detected_version,
        "format_kind": meta_kind,
        "gaussian_count": meta.get("count"),
        "generator": meta.get("asset", {}).get("generator"),
        "bounds": bounds,
        "preview_url": preview_url,
        "resolved_from": raw if raw != model_id else None,
        "cdn": cdn,
    }


@router.post("/supersplat/preview", summary="预览模型信息（不下载）")
async def preview_model(
    body: DownloadRequest,
    current_user: User = Depends(require_role("admin")),
):
    """获取模型元数据预览信息（双格式回退：meta.json / lod-meta.json）"""
    # ★ 知天下平台：走其详情接口（不需要 SuperSplat CDN 探测）
    if body.platform == "explorerglobal":
        detail = eg_fetch_detail(body.model_id)
        if detail is None:
            raise HTTPException(
                status_code=404,
                detail="知天下模型不存在或未公开",
            )
        return eg_build_preview(detail, body.model_id)

    cdn, detected_version = _pick_cdn(body.model_id, body.version)
    meta, meta_kind = _fetch_root_meta(body.model_id, detected_version, cdn)
    if meta is None:
        raise HTTPException(
            status_code=404,
            detail="模型不存在或未公开（meta.json 与 lod-meta.json 均不可得，HTTP 403/404）",
        )

    preview_url = f"https://s3-eu-west-1.amazonaws.com/images.playcanvas.com/splat/{body.model_id}/v{detected_version}/xl.webp"

    # LOD 八叉树格式：包围盒在 tree.bound；标准格式在 means.mins/maxs
    if meta_kind == "lod":
        bound = meta.get("tree", {}).get("bound", {})
        bounds = {"min": bound.get("min"), "max": bound.get("max")}
    else:
        bounds = {
            "min": meta.get("means", {}).get("mins"),
            "max": meta.get("means", {}).get("maxs"),
        }

    return {
        "model_id": body.model_id,
        "version": detected_version,
        "format_kind": meta_kind,
        "gaussian_count": meta.get("count"),
        "generator": meta.get("asset", {}).get("generator"),
        "bounds": bounds,
        "preview_url": preview_url,
        "cdn": cdn,
    }


@router.get("/supersplat/health", summary="环境健康检查")
async def health_check(
    current_user: User = Depends(require_role("admin")),
):
    """
    检查下载环境是否就绪：
    - splat-transform 工具可用性
    - CDN 连通性
    """
    import urllib.request
    import urllib.error

    checks = {}

    # splat-transform
    ok, msg = check_splat_transform()
    checks["splat_transform"] = {"ok": ok, "message": msg}

    # CDN 连通性（用已知存在的模型探测）
    test_id = "30269d18"
    for cdn in CDN_MIRRORS:
        try:
            req = urllib.request.Request(
                f"{cdn}/{test_id}/v1/meta.json",
                headers={"User-Agent": "Mozilla/5.0"},
            )
            with urllib.request.urlopen(req, timeout=8) as resp:
                resp.read()
            checks[cdn] = "ok"
        except urllib.error.HTTPError as e:
            checks[cdn] = f"HTTP {e.code}"
        except Exception as e:
            checks[cdn] = str(e)[:100]

    overall = all(v == "ok" for k, v in checks.items() if k != "splat_transform") and checks.get("splat_transform", {}).get("ok", False)
    return {"healthy": overall, "checks": checks}


@router.post("/supersplat/tasks/{task_id}/convert", summary="手动触发 PLY 转换")
async def convert_task(
    task_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """手动触发已下载模型的 PLY 转换（用户点击"转换"按钮时调用）"""
    return await execute_conversion(db, task_id)


@router.get("/supersplat/tasks/{task_id}/convert-status", summary="检查转换结果")
async def check_convert_status(
    task_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """检查任务当前的转换状态"""
    task = await db.get(SuperSplatTask, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")
    return {
        "status": task.status,
        "progress": task.progress,
        "message": task.message,
        "ply_path": task.ply_path,
    }


@router.post("/supersplat/models/{model_id}/import", summary="导入下载的模型到模型管理")
async def import_to_model_list(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """将已下载的 SuperSplat 模型导入到模型管理列表"""
    import os as _os
    from pathlib import Path as _Path
    import uuid as _uuid

    # 查找 SuperSplat 任务
    result = await db.execute(
        select(SuperSplatTask)
        .where(SuperSplatTask.model_id == model_id)
        .order_by(desc(SuperSplatTask.created_at))
        .limit(1)
    )
    task = result.scalar_one_or_none()
    if not task:
        raise HTTPException(status_code=404, detail="未找到该模型的下载记录")
    if task.status not in ("completed", "partial"):
        raise HTTPException(status_code=400, detail=f"模型状态为 {task.status}，无法导入")

    # ★ 知天下平台：SOG 单文件，本引擎原生支持，直接以 sog 格式入库。
    #   不走 PLY/流式转换分支，独立 early-return，原 SuperSplat 逻辑零改动。
    if task.platform == "explorerglobal":
        model_dir = _Path(str(task.output_dir)) if task.output_dir else None
        sog_path = model_dir / "model.sog" if model_dir else None
        if not sog_path or not sog_path.exists():
            raise HTTPException(status_code=404, detail="未找到 model.sog，请先下载完成")
        # 静态 URL 自包含计算（避免依赖函数下方才定义的 _to_static_url）
        from app.utils.model_path import get_models_root as _gmr
        _models_root = _gmr()
        try:
            _rel = sog_path.resolve().relative_to(_models_root)
            model_url = f"/static-models/{_rel.as_posix()}"
        except ValueError:
            model_url = str(sog_path.resolve())
        existing = await db.execute(
            select(Model3D).where(Model3D.name == (task.title or task.model_id)).limit(1)
        )
        existing_model = existing.scalar_one_or_none()
        if existing_model:
            task.imported = True
            task.imported_model_id = existing_model.id
            await db.commit()
            return {
                "message": f"该模型已存在于模型管理列表 (ID: {existing_model.id})",
                "already_imported": True,
                "model": {
                    "id": existing_model.id,
                    "name": existing_model.name,
                    "format": existing_model.format,
                    "stream_url": existing_model.stream_url,
                },
            }
        new_model = Model3D(
            id=str(_uuid.uuid4()),
            name=task.title or task.model_id,
            description=f"从知天下导入(SOG): {task.model_id}",
            category="other",
            status="pending",
            model_url=model_url,
            format="sog",
            stream_url=model_url,
            file_size=sog_path.stat().st_size,
            polygon_count=task.gaussian_count,
            created_by=current_user.id,
        )
        db.add(new_model)
        await db.commit()
        await db.refresh(new_model)
        task.imported = True
        task.imported_model_id = new_model.id
        await db.commit()
        return {
            "message": f"模型 {new_model.name} 已以【SOG】格式导入模型管理，等待审核",
            "already_imported": False,
            "model": {
                "id": new_model.id,
                "name": new_model.name,
                "status": new_model.status,
                "format": new_model.format,
                "stream_url": new_model.stream_url,
                "file_size": new_model.file_size,
            },
        }

    # 如果已标记导入，直接返回导入信息
    if task.imported:
        return {
            "message": f"该模型已于之前导入到模型管理 (ID: {task.imported_model_id or '未知'})",
            "already_imported": True,
            "model": {"id": task.imported_model_id} if task.imported_model_id else {},
        }

    # ★ 优先使用流式格式 (2026-08-05)：如果 output_dir 下存在 meta.json + *.webp 流式目录，
    #   直接以 streaming 格式入库（model_url = meta.json URL），大幅节省首加载带宽。
    #   PLY 仅在流式文件不存在时作为 fallback。
    ply_path = task.ply_path
    if not ply_path or not _Path(ply_path).exists():
        model_dir = _Path(str(task.output_dir)) if task.output_dir else None
        if model_dir and (model_dir / "output.ply").exists():
            ply_path = str(model_dir / "output.ply")
        else:
            raise HTTPException(status_code=404, detail="模型文件不存在，请先下载完成")

    model_dir = _Path(str(task.output_dir)) if task.output_dir else _Path(ply_path).parent
    # 解析原始 PLY 的静态 URL（供 LOD 建造优先使用，避免降级到 meta.json 二次量化）
    from app.utils.model_path import get_models_root as _gmr
    _models_root = _gmr()

    def _to_static_url(abs_path: _Path) -> str:
        try:
            rel = abs_path.resolve().relative_to(_models_root)
            return f"/static-models/{rel.as_posix()}"
        except ValueError:
            return str(abs_path)
    ply_static = _to_static_url(_Path(ply_path).resolve()) if ply_path else None
    # ★ 双格式：标准流式(meta.json) 优先，LOD 八叉树流式(lod-meta.json) 兜底 —— 引擎 GSplatHandler 原生路由 lod-meta.json
    _std_meta = model_dir / "meta.json" if model_dir else None
    _lod_meta = model_dir / "lod-meta.json" if model_dir else None

    def _meta_ver(p) -> int:
        try:
            import json as _json
            with open(p, "r", encoding="utf-8") as _f:
                return int((_json.loads(_f.read(400000)) or {}).get("version") or 0)
        except Exception:  # noqa: BLE001 —— 读不到就按旧格式处理
            return 0

    _stream_meta = _std_meta if (_std_meta and _std_meta.exists()) else _lod_meta
    _sog_ver = _meta_ver(_stream_meta) if (_stream_meta and _stream_meta.exists()) else 0
    # ★ 2026-11-21：SOG meta v3（SuperSplat 新导出）当前引擎 SogParser 不支持（实测 iframe 内
    #   TypeError 后黑屏/落地页）。有 PLY 就按 PLY 入库；没有 PLY 就明确拒绝，绝不入库一个打不开的流式模型。
    _v3 = _sog_ver >= 3
    has_streaming = bool(model_dir) and (_stream_meta is not None and _stream_meta.exists()) and not _v3
    if _v3 and not (ply_path and _Path(ply_path).exists()):
        raise HTTPException(
            status_code=409,
            detail="该模型是 SOG v3 新格式，当前引擎无法直接渲染；请先在抓取列表点『重试转换 PLY』，转换完成后再导入",
        )
    if not has_streaming and not ply_path:
        raise HTTPException(status_code=404, detail="模型文件不存在，请先下载完成")

    # 检查是否已存在同名模型
    existing = await db.execute(
        select(Model3D).where(Model3D.name == (task.title or task.model_id)).limit(1)
    )
    existing_model = existing.scalar_one_or_none()
    if existing_model:
        # ★ 已存在但未被标记 → 自动升级为流式（如果当前目录有 meta.json）+ 更新标记后返回
        #   解决"历史导入为 PLY，但目录其实有 meta.json"的问题（如飞机引擎 522MB → 7MB 流式）
        upgraded_to_streaming = False
        repaired_to_ply = False
        if _v3 and ply_path and existing_model.format == "streaming":
            # 历史误导入的 v3 流式记录：改回 PLY（否则前台/向导都是黑屏）
            existing_model.format = "ply"
            existing_model.model_url = ply_static
            existing_model.stream_url = None
            existing_model.model_url_fallback = ply_static
            existing_model.file_size = _Path(ply_path).stat().st_size
            _md = existing_model.metadata_json if isinstance(existing_model.metadata_json, dict) else {}
            _md["sog_version"] = _sog_ver
            existing_model.metadata_json = _md
            repaired_to_ply = True
        elif has_streaming and (existing_model.format != "streaming" or not existing_model.stream_url):
            meta_abs = _stream_meta.resolve()
            new_model_url = _to_static_url(meta_abs)
            existing_model.format = "streaming"
            existing_model.model_url = new_model_url
            existing_model.stream_url = new_model_url
            total_size = sum(p.stat().st_size for p in model_dir.rglob("*") if p.is_file())
            existing_model.file_size = total_size
            existing_model.description = (existing_model.description or "") + " [已自动升级为流式]"
            # ★ 记录原始 PLY，供后续一键转 LOD 优先使用（避免降级到 meta.json 二次量化）
            if ply_static:
                existing_model.model_url_fallback = ply_static
                _md = existing_model.metadata_json if isinstance(existing_model.metadata_json, dict) else {}
                _md.update({
                    'original_url': ply_static,
                    'original_format': 'ply',
                    'original_size': _Path(ply_path).stat().st_size if ply_path else 0,
                })
                existing_model.metadata_json = _md
            upgraded_to_streaming = True
        task.imported = True
        task.imported_model_id = existing_model.id
        await db.commit()
        msg = f"该模型已存在于模型管理列表 (ID: {existing_model.id})"
        if upgraded_to_streaming:
            msg += "，已自动从 PLY 升级为流式"
        if repaired_to_ply:
            msg += "，检测到 SOG v3 无法预览，已改为 PLY 入库"
        return {
            "message": msg,
            "already_imported": True,
            "upgraded_to_streaming": upgraded_to_streaming,
            "repaired_to_ply": repaired_to_ply,
            "model": {
                "id": existing_model.id,
                "name": existing_model.name,
                "format": existing_model.format,
                "stream_url": existing_model.stream_url,
            },
        }

    # ★ 决定入库格式：流式（优先）vs PLY（兜底）
    # ★ 2026-08-24 修复: 此前 _Path×4/models 指向 backend/models（错误），
    #   与 /static-models 挂载的 web3D/models 不一致 → relative_to 抛 ValueError → 绝对路径入库。
    #   统一走权威入口 get_models_root()（_to_static_url 已在上文定义，供原始 PLY 记录复用）。

    # 原始 PLY 静态 URL（PLY 兜底分支里 model_url 即 PLY，无需 fallback）
    model_url_fallback_value: str | None = None
    metadata_json_value = None
    if has_streaming:
        meta_abs = _stream_meta.resolve()
        model_url = _to_static_url(meta_abs)
        # ★ 流式格式：file_size 统计目录总大小（meta.json + 所有 .webp 分片）
        total_size = sum(p.stat().st_size for p in model_dir.rglob("*") if p.is_file())
        fmt = "streaming"
        stream_url_value = model_url
        if ply_static:
            # ★ 记录原始 PLY，供后续一键转 LOD 优先使用（避免降级到 meta.json 二次量化）
            model_url_fallback_value = ply_static
            metadata_json_value = {
                'original_url': ply_static,
                'original_format': 'ply',
                'original_size': _Path(ply_path).stat().st_size,
            }
        if _v3:
            description = f"从 SuperSplat 导入(SOG v3 → PLY): {task.model_id}"
            metadata_json_value = dict(metadata_json_value or {})
            metadata_json_value["sog_version"] = _sog_ver
        else:
            description = f"从 SuperSplat 导入(流式优先): {task.model_id}"
    else:
        ply_abs = _Path(ply_path).resolve()
        model_url = _to_static_url(ply_abs)
        total_size = ply_abs.stat().st_size
        fmt = "ply"
        stream_url_value = None
        description = f"从 SuperSplat 导入(仅PLY): {task.model_id}"

    new_model = Model3D(
        id=str(_uuid.uuid4()),
        name=task.title or task.model_id,
        description=description,
        category="other",
        status="pending",
        model_url=model_url,
        format=fmt,
        stream_url=stream_url_value,  # ★ 流式 URL 字段（流式格式时指向 meta.json）
        model_url_fallback=model_url_fallback_value,  # ★ 原始 PLY，供一键转 LOD 优先使用
        metadata_json=metadata_json_value,
        file_size=total_size,
        polygon_count=task.gaussian_count,
        created_by=current_user.id,
    )
    db.add(new_model)
    await db.commit()
    await db.refresh(new_model)

    # 标记任务为已导入
    task.imported = True
    task.imported_model_id = new_model.id
    await db.commit()

    # ★ 提示用户本次用了流式 vs PLY
    used_format_msg = "PLY（SOG v3 不支持流式）" if _v3 else ("流式" if has_streaming else "PLY")
    return {
        "message": f"模型 {new_model.name} 已以【{used_format_msg}】格式导入模型管理，等待审核",
        "already_imported": False,
        "model": {
            "id": new_model.id,
            "name": new_model.name,
            "status": new_model.status,
            "format": new_model.format,
            "stream_url": new_model.stream_url,
            "file_size": total_size,
        },
    }


# ══════════════════════════════════════════════════════════════════════
# 手机端「模型抓取」（2026-10-12）—— 两个**新增**端点，与现有 admin 链路完全隔离
#
# 为什么单独做，而不是让手机复用 download + convert：
#   ① 现有链路是**两步**（download → 手动点 convert），手机要的是"给链接 → 拿到文件"；
#   ② 现有产物只落服务器磁盘、走后台模型管理列表，手机拿不到**可下载的单文件出口**；
#   ③ 手机不该拿到服务端绝对路径（Windows 路径），只能由后端给流式出口。
#
# 隔离原则：只在**编排层**新增，内部全部复用既有 service 函数
#   （create_task / execute_download / execute_conversion），
#   不复制任何业务规则；现有 /download /convert /import 一行未动。
# ══════════════════════════════════════════════════════════════════════


class GrabRequest(BaseModel):
    model_id: str = Field(..., description="模型ID")
    platform: str = Field("supersplat", description="来源平台: supersplat / explorerglobal")
    version: int = Field(0, ge=0, description="模型版本号；0=自动探测(推荐)，1/2/3=指定优先（探测失败再回退）")
    title: Optional[str] = Field(None, description="模型标题")


async def _grab_prepare(task_id: str, platform: str) -> None:
    """手机抓取的准备流程：下载（SuperSplat 再自动转 PLY），最终产出**单文件**。

    - explorerglobal：.sog 本身就是单文件且引擎原生可渲染，下载完即完成；
    - supersplat：meta.json + .webp 分片，手机看不了 ⇒ 补一步转 output.ply。
    """
    from app.database import async_session_maker
    try:
        async with async_session_maker() as session:
            await execute_download(session, task_id)

        if (platform or "supersplat") != "explorerglobal":
            async with async_session_maker() as s:
                t = await s.get(SuperSplatTask, task_id)
                if t is not None and t.status == "downloaded":
                    logger.info(f"[grab] {task_id} 分片已下载，自动转 PLY（手机需要单文件）")
                    async with async_session_maker() as s2:
                        await execute_conversion(s2, task_id)
    except Exception as e:  # 后台任务绝不静默：异常必须进日志
        logger.exception(f"[grab] 准备失败 task={task_id}: {e}")


@router.post("/supersplat/grab", summary="手机端抓取模型（提交，产出可下载单文件）")
async def grab_model(
    body: GrabRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """提交抓取任务：后端完成"下载(+转码)"后，用 GET /grab/{task_id}/file 取单文件。"""
    result = await db.execute(
        select(SuperSplatTask).where(SuperSplatTask.model_id == body.model_id).limit(1)
    )
    existing = result.scalar_one_or_none()

    if existing and existing.status in ("pending", "downloading", "converting"):
        return {"task": existing.to_dict(), "message": "该模型已有进行中的任务"}

    if existing and existing.status == "completed":
        # 幂等：服务器端已有产物，直接可下载，不再重跑一遍
        return {"task": existing.to_dict(), "message": "模型已在服务器端就绪，可直接下载"}

    if existing and existing.status == "downloaded":
        # 分片已下完但没转码 ⇒ 只补转码这一步，不重复下载
        if (existing.platform or "supersplat") != "explorerglobal":
            async def _only_convert(tid: str = existing.id) -> None:
                from app.database import async_session_maker as _m
                try:
                    async with _m() as s:
                        await execute_conversion(s, tid)
                except Exception as e:
                    logger.exception(f"[grab] 补转码失败 {tid}: {e}")

            _spawn_background(_only_convert())
            return {"task": existing.to_dict(), "message": "分片已下载，正在补转码"}
        return {"task": existing.to_dict(), "message": "模型已在服务器端就绪，可直接下载"}

    task = await create_task(db, body.model_id, body.version, body.title, body.platform)
    _spawn_background(_grab_prepare(task.id, body.platform))
    return {"task": task.to_dict(), "message": "抓取任务已提交"}


@router.get("/supersplat/grab/{task_id}/file", summary="手机端抓取：下载单文件")
async def grab_file(
    task_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """取抓取产出的单文件（流式）。未就绪返回 202 + 进度，供手机轮询。"""
    task = await db.get(SuperSplatTask, task_id)
    if not task:
        raise HTTPException(status_code=404, detail="任务不存在")

    if task.status in ("pending", "downloading", "converting"):
        return JSONResponse(
            status_code=202,
            content={
                "ready": False,
                "status": task.status,
                "progress": task.progress,
                "message": task.message,
            },
        )
    if task.status == "failed":
        raise HTTPException(status_code=400, detail=task.message or "抓取失败")

    # 定位单文件：知天下 = model.sog；SuperSplat = output.ply（转换产物）
    out_dir = _FilePath(task.output_dir) if task.output_dir else None
    if (task.platform or "supersplat") == "explorerglobal":
        fpath = (out_dir / "model.sog") if out_dir else None
    else:
        fpath = (
            _FilePath(task.ply_path)
            if task.ply_path
            else ((out_dir / "output.ply") if out_dir else None)
        )

    if not fpath or not fpath.exists():
        raise HTTPException(status_code=404, detail="模型文件尚未生成，请稍后重试")

    size = fpath.stat().st_size
    filename = f"{task.model_id}{fpath.suffix}"

    def _iter():
        with open(fpath, "rb") as fh:
            while True:
                chunk = fh.read(1024 * 256)
                if not chunk:
                    break
                yield chunk

    return StreamingResponse(
        _iter(),
        media_type="application/octet-stream",
        headers={
            "Content-Length": str(size),
            "Content-Disposition": f'attachment; filename="{filename}"',
        },
    )
