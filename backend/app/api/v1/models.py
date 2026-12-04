"""
Web3D Backend - 3D模型API路由
3D Model API endpoints with full CRUD operations
"""
from pydantic import BaseModel, Field
from fastapi import APIRouter, Depends, HTTPException, Query, status, UploadFile, File, Form, Request
from fastapi.responses import RedirectResponse, StreamingResponse
from sqlalchemy import or_, and_, func, select, func as sa_func
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.exc import NoSuchTableError, OperationalError, ProgrammingError, DataError
from typing import List, Optional, Dict, Any
import math
import os
import json
import uuid
import base64
import hashlib
import time
import secrets
import shutil
import tempfile
import zipfile
import urllib.parse
from pathlib import Path
from datetime import datetime, timezone
import asyncio

from app.database import get_db
from app.models.user import User
from app.models.model import Model3D, ModelLike
from app.models.annotation import Annotation
from app.models.audit_log import AuditLog
from app.schemas.annotation import AnnotationResponse, AnnotationBulkUpdate
from app.schemas.model import (
    ModelCreate,
    ModelUpdate,
    ModelResponse,
    ModelListResponse,
    ModelReviewRequest,
    BatchReviewRequest,
    ModelStatus,
)
from app.dependencies import get_current_user, require_role
from app.core.quota_guard import require_model_quota
from app.utils.model_path import (
    get_models_root, detect_collision_url, resolve_collision_dir,
    lod_bundle_bytes, static_model_dir, resolve_stream_base,
)
from app.api.v1.settings import _load_model_protection
from app.config import settings
from loguru import logger


# 全局版本号（每次发布更新时递增）
_homepage_version: int = int(datetime.utcnow().timestamp())


router = APIRouter()


def _dir_has_streamable(model_dir, model=None) -> bool:
    """统一「可流式」判定口径（2026-10-10）：
    单级 meta.json / 分级 lod-meta.json 磁盘存在，或 format=streaming / stream_url 非空，
    任一成立即可流式。此前筛选/统计只查 meta.json，与列表徽标（含 LOD）口径不一致，
    导致「流式模型 43」但点筛选看不到 LOD 模型的矛盾。"""
    try:
        if (model_dir / "meta.json").exists() or (model_dir / "lod-meta.json").exists():
            return True
    except OSError:
        pass
    if model is not None:
        return getattr(model, "format", None) == "streaming" or bool(getattr(model, "stream_url", None))
    return False


# ★ 2026-10-18：LOD 转换任务状态聚合（convert_tasks.model_id → models_3d.id）
#   覆盖四条建造路径：上传自动(auto-lod-*)/上传显式 sog-lod/行内单模型/批量(batch-lod-*)。
_LOD_TASK_ACTIVE = ("running", "queued", "partial", "paused")
_LOD_TASK_VISIBLE = _LOD_TASK_ACTIVE + ("failed",)
_LOD_TASK_FORMATS = ("lod-sog", "sog-lod")  # 排除单级流式(streaming)任务，防语义串味
# ★ 2026-10-29 碰撞体生成任务（行走模式 walk 前置产物）：ConvertTask.target_format='collision'
#   —— 与 LOD 任务共用同一张表与同一把机器级锁，只是 target_format 不同，语义互不串味。
_COL_TASK_FORMATS = ("collision",)
_LOD_STALE_MS = 50 * 60 * 1000  # running 陈旧线：timeout_sec(默认1800s)+20min 余量；
#   配合 CLI 进程存活表双重判定，防后端崩溃/OOM 后 DB 停 running ⇒ 列表永久「转换中」
_COL_STALE_MIN = 15  # 碰撞体任务专属陈旧线（生成端每 60s 写一次心跳，15 分钟无更新即判死）


def _fresh_task_cutoff():
    """「转换中」统计/筛选的新鲜度下界（与 _LOD_STALE_MS 同口径，SQLite 存的是 naive UTC）。"""
    from datetime import datetime as _dt, timedelta as _td
    return _dt.utcnow() - _td(milliseconds=_LOD_STALE_MS)


def _fresh_task_cond():
    """活跃任务「新鲜」条件：碰撞体任务有心跳（每 60s 写 DB）⇒ 15 分钟未更新即视为死任务；
    LOD/流式任务可能有长时间静默计算步 ⇒ 保持 50 分钟口径（各自不误判）。"""
    from datetime import datetime as _dt, timedelta as _td
    from sqlalchemy import case
    from app.models.convert_task import ConvertTask as _CT
    now = _dt.utcnow()
    return _CT.updated_at >= case(
        (_CT.target_format == "collision", now - _td(minutes=_COL_STALE_MIN)),
        else_=now - _td(milliseconds=_LOD_STALE_MS),
    )


def _read_live_progress(task_id: str):
    """读任务 status.json 的实时进度。

    DB 记录只在首/末态写，构建中间进度（抽稀/组装/体素化各跳）只刷 status.json
    ⇒ 列表「转换中 xx%」以它为准，避免分钟级建造全程只显示 5%（审查 P1-5）。
    ★ 2026-10-30：碰撞体任务的状态文件已随产物移入 <模型目录>/collision/，
      这里统一走 model_convert._status_path()（它会查碰撞体任务的状态目录注册表）。
    """
    try:
        import json as _json
        from app.api.v1.model_convert import _status_path as _sp
        p = _sp(task_id)
        if not p.exists():
            return None
        sd = _json.loads(p.read_text(encoding="utf-8")) or {}
        if sd.get("status") in _LOD_TASK_ACTIVE:
            return {"progress": int(sd.get("progress") or 0), "message": sd.get("message") or ""}
    except Exception:
        return None
    return None


# ★ 2026-11-13「后台加载卡」治理（实测：/models 90s、/docs 都超时）：
#   这个补全要读 voxel.json + 跑 walk_verdict（单模型 ~2s），而列表页每次分页都会调用
#   （page_size 可达 100）⇒ 同步执行**堵死 asyncio 事件循环**，整站跟着卡。
#   现在改成「缓存 + 后台预热」：
#     · 有缓存（产物文件签名未变）⇒ 立刻用；
#     · 没有 ⇒ **本次响应不等**（前端先显示"待复核"），丢后台线程算完写缓存，下次访问即准确。
#   这样任何分页请求都只花几毫秒，重活永不阻塞事件循环。
_LIVE_COL_CACHE: dict = {}          # {model_id: (signature, col)}
_LIVE_COL_CACHE_MAX = 800
_LIVE_COL_TASKS: set = set()        # 持有后台任务引用，避免被 GC


def _live_col_signature(model, raw_url: str, resp):
    """缓存签名：产物文件 mtime/size + 是否已有 walk_ok + 机位（变了才重算）。"""
    try:
        from app.services.collision_convert import home_dir, _voxel_paths
        d = home_dir(model.id, raw_url)
        vp = _voxel_paths(d)[0] if d is not None else None
        st = vp.stat() if (vp is not None and vp.exists()) else None
        col = resp.collision_meta if isinstance(resp.collision_meta, dict) else {}
        cam = model.camera_params if isinstance(model.camera_params, str) else ''
        return (st.st_mtime_ns if st else 0, st.st_size if st else 0,
                'walk_ok' in col, str(cam)[:120])
    except Exception:  # noqa: BLE001
        return (0, 0, False, '')


def _compute_live_col(model_id: str, raw_url: str, cam_raw, base_col: dict) -> Optional[dict]:
    """（同步、跑在线程池里）读 voxel 补 horizontal / walk_ok。"""
    from app.services.collision_convert import (
        home_dir, _voxel_paths, _voxel_horizontal, walk_verdict,
    )
    d = home_dir(model_id, raw_url)
    if d is None or not d.is_dir():
        return None
    col = dict(base_col)
    if col.get('horizontal') in (None, [], 0):
        hz = _voxel_horizontal(_voxel_paths(d)[0])
        if hz:
            col['horizontal'] = hz
    if 'walk_ok' not in col:
        cam = None
        try:
            cp = json.loads(cam_raw) if isinstance(cam_raw, str) else (cam_raw or {})
            cam = (cp or {}).get('position') or (cp or {}).get('pos') or None
        except Exception:  # noqa: BLE001
            cam = None
        try:
            wc = walk_verdict(d, cam, col.get('size'))
        except Exception as e:  # noqa: BLE001
            wc = {'ok': False, 'issues': [f'几何验收未能执行（{type(e).__name__}: {str(e)[:80]}）'
                                          f'⇒ 按『待复核』处理，勿当作达标'], 'metrics': {}}
        col.setdefault('walk_ok', wc.get('ok'))
        col.setdefault('walk_issues', wc.get('issues') or [])
        col.setdefault('walk_metrics', wc.get('metrics') or {})
    return col


def _merge_live_collision_meta(resp, model, raw_url: str) -> None:
    """把「磁盘上真实的碰撞体指标」补进 collision_meta（只读）。

    ★ 命中缓存立即补；未命中则**只丢后台预热、本次不等待**（重活不阻塞事件循环）。
    """
    try:
        if not getattr(resp, "collision_url", None):
            return
        col = dict(resp.collision_meta) if isinstance(resp.collision_meta, dict) else {}
        need_h = col.get("horizontal") in (None, [], 0)
        need_w = "walk_ok" not in col
        if not (need_h or need_w):
            return
        sig = _live_col_signature(model, raw_url, resp)
        hit = _LIVE_COL_CACHE.get(model.id)
        if hit and hit[0] == sig:
            resp.collision_meta = dict(hit[1])
            return
        import asyncio as _aio

        async def _warm() -> None:
            try:
                got = await _aio.to_thread(_compute_live_col, model.id, raw_url, model.camera_params, col)
                if got:
                    if len(_LIVE_COL_CACHE) > _LIVE_COL_CACHE_MAX:
                        _LIVE_COL_CACHE.clear()
                    _LIVE_COL_CACHE[model.id] = (sig, got)
            except Exception:  # noqa: BLE001
                pass

        task = _aio.create_task(_warm())
        _LIVE_COL_TASKS.add(task)
        task.add_done_callback(_LIVE_COL_TASKS.discard)
    except Exception as e:  # noqa: BLE001 —— 只读补全失败不影响响应
        logger.debug(f"[models] 碰撞体指标补全失败（忽略）: {e}")


async def _merge_live_collision_meta_now(resp, model, raw_url: str) -> None:
    """详情页专用：命中缓存立即补；未命中就**等一次**（单模型，用户正等这份详情）。

    列表页用非阻塞版（后台预热），详情页需要完整结论，所以这里 await 计算。
    """
    try:
        if not getattr(resp, "collision_url", None):
            return
        col = dict(resp.collision_meta) if isinstance(resp.collision_meta, dict) else {}
        need_h = col.get("horizontal") in (None, [], 0)
        need_w = "walk_ok" not in col
        if not (need_h or need_w):
            return
        sig = _live_col_signature(model, raw_url, resp)
        hit = _LIVE_COL_CACHE.get(model.id)
        if hit and hit[0] == sig:
            resp.collision_meta = dict(hit[1])
            return
        import asyncio as _aio
        got = await _aio.to_thread(_compute_live_col, model.id, raw_url, model.camera_params, col)
        if got:
            if len(_LIVE_COL_CACHE) > _LIVE_COL_CACHE_MAX:
                _LIVE_COL_CACHE.clear()
            _LIVE_COL_CACHE[model.id] = (sig, got)
            resp.collision_meta = got
    except Exception as e:  # noqa: BLE001
        logger.debug(f"[models] 详情碰撞体指标补全失败（忽略）: {e}")


def _public_collision_meta(model) -> Optional[dict]:
    """公开接口用的**精简**碰撞元信息（只用于前端判断"要不要开放行走"）。

    ★ 2026-11-05（#97）：公开接口此前只下发 collision_url，不下发 walk_ok ⇒
      前端无法知道"碰撞体存在但走不动"。实测刘祠：walk_ok=false（1.7m 净空可站面积 ~1m²、
      机位在模型外侧约 1.3m），引擎只按"场景≥5m"放开 walk ⇒ 进得去走不了/被重定位 14~43m。
      这里从**已落库的 metadata** 读取（零磁盘 IO）；没有该键时返回 None（前端按"未知"处理，行为不变）。
    """
    try:
        md = model.metadata_json if isinstance(model.metadata_json, dict) else {}
        col = md.get("collision") if isinstance(md.get("collision"), dict) else None
        if not col:
            return None
        return {"walk_ok": col.get("walk_ok"), "horizontal": col.get("horizontal")}
    except Exception:  # noqa: BLE001
        return None




async def _attach_lod_tasks(db, responses) -> None:
    """把每个模型的最新 LOD 转换任务状态挂到 resp.lod_task（非致命：异常仅告警降级）。

    ★ 2026-10-18 审查修复（P0-3）：取「最新一条」时**不预过滤 status**——
      预过滤会把 completed 排除，「最新」从而落在旧的 failed 行上 ⇒ 失败后重转
      成功，列表仍永久显示「转换失败」（与初衷正好相反）。现取全量最新后判断：
      completed 不挂（产物就绪由 has_lod 徽标反映）；active 需过存活/陈旧判定。

    ★ 2026-10-29：抽取为通用实现 `_attach_convert_tasks`，LOD 与碰撞体共用（口径单一）。
    """
    await _attach_convert_tasks(db, responses, _LOD_TASK_FORMATS, "lod_task")


async def _attach_collision_tasks(db, responses) -> None:
    """碰撞体生成任务状态 → resp.collision_task（与 LOD 列同构，独立字段互不覆盖）。"""
    await _attach_convert_tasks(db, responses, _COL_TASK_FORMATS, "collision_task")


async def _attach_convert_tasks(db, responses, task_formats, attr: str) -> None:
    """通用实现：把每个模型的最新 ConvertTask（限定 target_format 集合）挂到 resp.<attr>。"""
    ids = [r.id for r in responses if getattr(r, "id", None)]
    if not ids:
        return
    try:
        from datetime import datetime, timezone, timedelta
        from sqlalchemy import select
        from app.models.convert_task import ConvertTask

        # 存活判定：CLI 子进程注册表（run_cli 线程注册）+ 强启表。
        # 任务刚启动时进程可能尚未注册 ⇒ 不能单靠内存表，必须配合陈旧阈值兜底。
        alive_ids: set = set()
        try:
            from app.api.v1.model_convert import _RUNNING_PROCS, _FORCE_START_TASKS
            alive_ids = set(_RUNNING_PROCS.keys()) | set(_FORCE_START_TASKS)
        except Exception:
            alive_ids = set()

        latest: dict = {}
        # SQLite 变量上限 999：按 400 分片（page_size 上限 500 + 过滤条件余量，审查 P2-1）
        for i in range(0, len(ids), 400):
            chunk = ids[i:i + 400]
            result = await db.execute(
                select(ConvertTask)
                .where(ConvertTask.model_id.in_(chunk),
                       ConvertTask.target_format.in_(task_formats))
                # 二级/三级排序保证确定性：SQLite CURRENT_TIMESTAMP 秒级精度，
                # 同秒多条记录（running→failed 秒切）顺序不定（审查 P1-3）
                .order_by(ConvertTask.updated_at.desc(),
                          ConvertTask.created_at.desc(),
                          ConvertTask.id.desc())
            )
            for t in result.scalars():
                if t.model_id and t.model_id not in latest:
                    latest[t.model_id] = t

        stale_cutoff = datetime.now(timezone.utc) - timedelta(milliseconds=_LOD_STALE_MS)
        # ★ 2026-10-31 审查修复：与 _fresh_task_cond() 同口径 —— 碰撞体任务每 60s 写一次心跳，
        #   15 分钟不更新即死；此前这里对两种任务统一用 50 分钟 ⇒ 后端崩溃后残留的
        #   collision「running」行会在列表上挂 35 分钟的「生成中」，用户以为还在跑。
        col_stale_cutoff = datetime.now(timezone.utc) - timedelta(minutes=_COL_STALE_MIN)
        for r in responses:
            t = latest.get(getattr(r, "id", None))
            if not t or t.status == "completed":
                continue  # 无任务 / 最新是完成态 ⇒ 不挂（has_lod 徽标已反映就绪）
            if t.status in _LOD_TASK_ACTIVE:
                # 僵尸判定：不在存活表 且 更新时间早于陈旧线 ⇒ 崩溃残留，不当「转换中」展示
                if t.task_id not in alive_ids:
                    ua = getattr(t, "updated_at", None)
                    if ua is not None and ua.tzinfo is None:
                        ua = ua.replace(tzinfo=timezone.utc)  # SQLite 回读为 naive
                    cutoff = col_stale_cutoff if t.target_format == "collision" else stale_cutoff
                    if ua is None or ua < cutoff:
                        continue
            payload = {
                "task_id": t.task_id,
                "status": t.status,
                "progress": t.progress,
                "message": t.message or "",
                # ★ 2026-10-30：带时间戳，前端可显示「最近更新 N 秒前」，区分
                #   「在跑但没细粒度进度」与「真卡住/真排队」——CLI 只在跳与跳之间回写状态。
                "updated_at": t.updated_at.isoformat() if getattr(t, "updated_at", None) else "",
                "created_at": t.created_at.isoformat() if getattr(t, "created_at", None) else "",
            }
            if t.status in _LOD_TASK_ACTIVE:
                live = _read_live_progress(t.task_id)
                if live:
                    payload["progress"] = live.get("progress", payload["progress"])
                    if live.get("message"):
                        payload["message"] = live["message"]
            setattr(r, attr, payload)
    except Exception as e:
        # error 级：迁移未执行（缺 model_id 列）时整个功能会静默失效，
        # 必须留明确告警信号而非 warning 淹没在日常日志里（审查 P1-4）
        logger.error(f"[models] {attr} 任务状态聚合失败（非致命，列降级为无状态）: {type(e).__name__}: {e}")


async def _log_action(
    db: AsyncSession,
    user: User,
    action: str,
    target_type: str,
    target_id: str,
    target_name: str,
    status: Optional[str] = None,
    detail: Optional[str] = None,
) -> None:
    """写入审计日志（不抛异常，避免影响主流程）。"""
    try:
        db.add(AuditLog(
            user_id=str(user.id) if user else None,
            username=user.username if user else None,
            action=action,
            target_type=target_type,
            target_id=target_id,
            target_name=target_name,
            status=status,
            detail=detail,
        ))
    except Exception as e:
        logger.warning(f"[AuditLog] failed to log {action}: {e}")


@router.get("/public", response_model=ModelListResponse)
async def list_public_models(
    db: AsyncSession = Depends(get_db),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=1, le=100),
    category: Optional[str] = None,
    show_on_homepage: Optional[bool] = Query(None),
    show_in_gallery: Optional[bool] = Query(None),
    show_in_mobile: Optional[bool] = Query(None, description="仅返回已同步到手机端 App 的模型（L1 准入）"),
    mobile_visible: Optional[bool] = Query(None, description="仅返回手机端 App 可见的模型（L2 显示）"),
    id: Optional[str] = Query(None, description="精确查找单个模型（/view/:id 分享页用）"),
):
    """
    公开模型列表（无需登录，仅显示已审核模型）
    Public model list (no auth required, approved models only)

    传 id 时跳过分页，直接返回该模型的单元素列表（供 /view/:id 分享页使用）。
    """
    try:
        # ★ 精确查找模式：分享页 /view/:id 用，按 ID 直接定位
        if id:
            result = await db.execute(
                select(Model3D).where(Model3D.id == id, Model3D.status == "approved")
            )
            model = result.scalar_one_or_none()
            if model:
                # 复用 has_streaming 检测逻辑
                from pathlib import Path
                current_file = Path(__file__).resolve()
                project_root = current_file.parent.parent.parent.parent.parent
                resp = ModelResponse.model_validate(model)
                raw_url = model.model_url or ""
                if raw_url.startswith("/static-models/"):
                    rel_path = raw_url[len("/static-models/"):]
                    model_file = project_root / "models" / rel_path
                    model_dir = model_file.parent
                    # ★ 探盘必须用解码后的路径：model_url 存的是百分号编码串，中文/空格目录
                    #   直接拼必然不命中 ⇒ has_streaming/has_lod 大面积假 false。
                    #   URL 仍按原始编码串构造，只有"文件在不在"这一步走解码。
                    _fs_dir = static_model_dir(raw_url) or model_dir
                    resp.has_streaming = (_fs_dir / "meta.json").exists()
                    # ★ 2026-11-25：流式/LOD 产物的基址以 DB 记录的 stream_url 为准，
                    #   仅当它指向真实存在的 meta.json/lod-meta.json（见 resolve_stream_base）。
                    #   model_url 指向共享转换目录时，旧逻辑会把别人的产物当成本模型的入口
                    #   ⇒ public 接口改写 stream_url，前台打开是另一个模型（丽水等 4 条实测黑屏）。
                    _base_dir, _base_rel, _ = resolve_stream_base(raw_url, model.stream_url)
                    _base_dir = _base_dir or _fs_dir
                    if _base_rel is None:
                        _base_rel = rel_path.rsplit("/", 1)[0] if "/" in rel_path else ""
                    resp.has_lod = (_base_dir / "lod-meta.json").exists()
                    resp.lod_size_bytes = lod_bundle_bytes(_base_dir) or None
                    # ★ 2026-10-29 行走模式：碰撞体（scene.voxel.json/.bin 或 .collision.glb）
                    #   就绪则下发 collision_url ⇒ 前端透传 ?collision= ⇒ 引擎 walkAllowed 可为真
                    #   （另有场景水平 ≥5m 门槛，由引擎侧自行判定）。
                    #   目录口径见 utils.model_path.resolve_collision_dir（与生成端同源）
                    resp.collision_url = detect_collision_url(
                        resolve_collision_dir(model.id, raw_url)
                    )
                    resp.has_collision = bool(resp.collision_url)
                    # ★ 2026-11-05（#97）：公开接口也要给 walk_ok，否则前端无法关闭"走不动"的行走入口
                    resp.collision_meta = resp.collision_meta or _public_collision_meta(model)
                    # ★ LOD 优先：分级流式(lod-meta.json) 优先于单级流式(meta.json)。
                    #   纯 sog-lod 产物（无单级 meta.json）此前 stream_url 保持 DB 旧值(.ply/空)，
                    #   前端 isStreaming=!!stream_url → 不会走分级；此处对称补全。
                    # 优先级：分级流式(lod-meta.json) > 单级流式(meta.json) > 单文件 SOG(model.sog)
                    # model.sog 兜底用于「规模分流」产物，否则分流生成的文件前端永远不会用到
                    suffix = (
                        "lod-meta.json" if resp.has_lod
                        else "meta.json" if resp.has_streaming
                        else "model.sog" if (_base_dir / "model.sog").exists()
                        else None
                    )
                    if suffix:
                        # ★ 基址用 _base_rel（与探盘目录同源），不要再用 model_url 的 rel_path
                        resp.stream_url = f"/static-models/{_base_rel}/{suffix}"
                return ModelListResponse(data=[resp], total=1, page=1, page_size=1, total_pages=1)
            return ModelListResponse(data=[], total=0, page=1, page_size=1, total_pages=0)

        query = select(Model3D).where(Model3D.status == "approved")
        
        if category:
            query = query.where(Model3D.category == category)
        
        if show_on_homepage is not None:
            query = query.where(Model3D.show_on_homepage == show_on_homepage)
        
        if show_in_gallery is not None:
            query = query.where(Model3D.show_in_gallery == show_in_gallery)
        
        if show_in_mobile is not None:
            query = query.where(Model3D.show_in_mobile == show_in_mobile)
        
        if mobile_visible is not None:
            query = query.where(Model3D.mobile_visible == mobile_visible)
        
        count_query = select(sa_func.count()).select_from(query.subquery())
        total_result = await db.execute(count_query)
        total = total_result.scalar() or 0
        
        offset = (page - 1) * page_size
        query = query.order_by(Model3D.created_at.desc()).offset(offset).limit(page_size)
        result = await db.execute(query)
        models = result.scalars().all()
        
        total_pages = math.ceil(total / page_size) if total > 0 else 0

        # ★ 动态计算 has_streaming / has_lod，并补全 stream_url 指向 meta.json
        #   避免 format='sog' 但 stream_url 为空时，前端把 .sog 文件直接传给 iframe 导致加载失败。
        from pathlib import Path
        current_file = Path(__file__).resolve()
        project_root = current_file.parent.parent.parent.parent.parent
        model_responses = []
        for model in models:
            resp = ModelResponse.model_validate(model)
            raw_url = model.model_url or ""
            if raw_url.startswith("/static-models/"):
                rel_path = raw_url[len("/static-models/"):]
                model_file = project_root / "models" / rel_path
                model_dir = model_file.parent
                # ★ 探盘必须用解码后的路径（同上：model_url 是百分号编码，中文目录直接拼
                #   必然不命中）。实测本分支在 266 条 approved 里造成 102 条 has_streaming
                #   假 false、4 条 has_lod 假 false；翻正后前端行为变化面（另测）：
                #   isStreaming 变化 0 条、内容 URL 改写 1 条（该条本就该走 LOD）。
                _fs_dir = static_model_dir(raw_url) or model_dir
                resp.has_streaming = (_fs_dir / "meta.json").exists()
                # ★ 2026-11-25：基址优先 DB stream_url（同 /public?id=，见 resolve_stream_base）
                _base_dir, _base_rel, _ = resolve_stream_base(raw_url, model.stream_url)
                _base_dir = _base_dir or _fs_dir
                if _base_rel is None:
                    _base_rel = rel_path.rsplit("/", 1)[0] if "/" in rel_path else ""
                resp.has_lod = (_base_dir / "lod-meta.json").exists()
                # ★ 前台徽标要用「LOD 包」体积：file_size 是源包（实测丽水 162.3MB = SOG 束本体），
                #   而 LOD 通道真正下载的是 lod-meta.json + 按需取的分块（同目录实测 80.5MB）。
                #   两个口径共用一个数字，用户就会拿源体积去预估 LOD 的加载时长。
                resp.lod_size_bytes = lod_bundle_bytes(_base_dir) or None
                # ★ 2026-10-29 行走模式：碰撞体就绪则下发 collision_url（前端透传 ?collision=）。
                #   与 /public?id= 单条分支同源；目录口径见 resolve_collision_dir（扁平上传走专用目录）
                _meta_rel = rel_path.rsplit("/", 1)[0] if "/" in rel_path else ""
                resp.collision_url = detect_collision_url(
                    resolve_collision_dir(model.id, raw_url)
                )
                resp.has_collision = bool(resp.collision_url)
                # ★ 2026-11-05（#97）：公开列表同样给 walk_ok（前端据此传 nowalk=1）
                resp.collision_meta = resp.collision_meta or _public_collision_meta(model)
                # ★ LOD 优先：分级流式(lod-meta.json) > 单级流式(meta.json)。
                #   纯 sog-lod 产物（只有 lod-meta.json + 分块、无单级 meta.json）此前不会改写
                #   stream_url → 前端仍走 DB 旧值(.ply)、不加载分级（文档 §9.6 未闭环项）。
                #   改写后前端 isStreaming → selectShowcaseEngine 强制 iframe → viewer26
                #   GSplatOctreeParser 解析 octree 分级。
                # 优先级：分级流式(lod-meta.json) > 单级流式(meta.json) > 单文件 SOG(model.sog)
                suffix = (
                    "lod-meta.json" if resp.has_lod
                    else "meta.json" if resp.has_streaming
                    else "model.sog" if (_base_dir / "model.sog").exists()
                    else None
                )
                if suffix:
                    # ★ 基址用 _base_rel（与探盘目录同源；model_url 可能指向共享目录）
                    meta_url = f"/static-models/{_base_rel}/{suffix}"
                    current_stream = resp.stream_url or ""
                    # ★ 逐字比较（不是 only-suffix）：DB 里存未编码中文时 suffix 相同但 URL 会 404
                    if current_stream != meta_url:
                        resp.stream_url = meta_url
            model_responses.append(resp)

        return ModelListResponse(
            data=model_responses,
            total=total,
            page=page,
            page_size=page_size,
            total_pages=total_pages,
        )
    except Exception as e:
        logger.error(f"Failed to list public models: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to list public models: {str(e)}"
        )


@router.get("/homepage", response_model=ModelListResponse)
async def list_homepage_models(
    db: AsyncSession = Depends(get_db),
):
    """
    首页模型列表（无需登录，仅返回 show_on_homepage=true 且审核通过的模型）
    按 sort_order 降序排列，并动态计算 has_streaming 字段
    Homepage model list (no auth, show_on_homepage & approved only)
    """
    try:
        query = select(Model3D).where(
            Model3D.status == "approved",
            Model3D.show_on_homepage == True,
        ).order_by(Model3D.sort_order.desc())
        
        count_query = select(sa_func.count()).select_from(query.subquery())
        total_result = await db.execute(count_query)
        total = total_result.scalar() or 0
        
        result = await db.execute(query)
        models = result.scalars().all()

        # ★ 动态计算 has_streaming / has_lod，并补全 stream_url 指向 meta.json
        from pathlib import Path
        current_file = Path(__file__).resolve()
        project_root = current_file.parent.parent.parent.parent.parent
        
        model_responses = []
        for model in models:
            resp = ModelResponse.model_validate(model)
            raw_url = model.model_url or ""
            if raw_url.startswith("/static-models/"):
                rel_path = raw_url[len("/static-models/"):]
                model_file = project_root / "models" / rel_path
                model_dir = model_file.parent
                # ★ 探盘走解码路径（model_url 是百分号编码，中文目录直接拼必然不命中）；
                #   下面构造 stream_url 仍用原始 model_dir，保持入库 URL 形态不变。
                _fs_dir = static_model_dir(raw_url) or model_dir
                resp.has_streaming = (_fs_dir / "meta.json").exists()
                # ★ 2026-11-25：LOD 标记按 DB stream_url 目录探（model_url 可能指向共享目录）
                _base_dir, _, _ = resolve_stream_base(raw_url, model.stream_url)
                resp.has_lod = ((_base_dir or _fs_dir) / "lod-meta.json").exists()
                if resp.has_streaming:
                    try:
                        meta_rel = model_dir.relative_to(project_root / "models").as_posix()
                        meta_url = f"/static-models/{meta_rel}/meta.json"
                        current_stream = resp.stream_url or ""
                        if not current_stream.endswith("/meta.json"):
                            resp.stream_url = meta_url
                    except Exception:
                        pass
            model_responses.append(resp)
        
        return ModelListResponse(
            data=model_responses,
            total=total,
            page=1,
            page_size=total or 50,
            total_pages=1 if total > 0 else 0,
        )
    except Exception as e:
        logger.error(f"Failed to list homepage models: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to list homepage models: {str(e)}"
        )


@router.get("/homepage/version")
async def get_homepage_version():
    """
    获取首页配置版本号（无需登录）
    客户端用于校验缓存是否过期，后台发布时自动更新版本号
    GET homepage cache version (no auth)
    """
    global _homepage_version
    return {"version": _homepage_version}


@router.post("/homepage/publish")
async def publish_homepage(
    current_user: User = Depends(require_role("admin")),
):
    """
    发布首页配置（管理员）
    更新版本号，客户端下次访问时将自动清除旧缓存
    Publish homepage configuration (admin only)
    """
    global _homepage_version
    _homepage_version = int(datetime.utcnow().timestamp())
    logger.info(f"Homepage published by {current_user.username}, version={_homepage_version}")
    return {"version": _homepage_version, "message": "首页配置已发布"}


def _incomplete_draft_cond():
    """「未完成上传」判据：pending 且没有海报（向导里没走完第 2 步拍照就关掉了）。

    ★ 2026-11-23（用户口径「没有拍照进入第二步骤没必要显示在列表当中」）：
      发布硬性要求海报（见 _publish_blockers），因此 pending + 无海报 = 永远发不出去的半成品。
      它们只在向导「已恢复的草稿」里继续处理，不进模型列表、不计入统计，
      避免用户看到一堆"没法编辑、只能删"的垃圾（向导垃圾桶此前只移出队列、不删库）。
    """
    return and_(Model3D.status == "pending",
                or_(Model3D.thumbnail_url.is_(None), Model3D.thumbnail_url == ""))


@router.get("", response_model=ModelListResponse)
@router.get("/", response_model=ModelListResponse)
async def list_models(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    page: int = Query(1, ge=1),
    page_size: int = Query(10, ge=1, le=500),
    # ★ 2026-11-13（实测 74s → 毫秒级）：lite=1 跳过「逐模型文件系统探测 + 任务聚合」。
    #   编辑器选模型只要 url/format/名称，命中/碰撞/任务徽标一律用不到。
    lite: bool = Query(False, description="轻量列表：跳过逐模型磁盘探测与任务聚合（编辑器选模型用）"),
    name: Optional[str] = None,
    category: Optional[str] = None,
    status_filter: Optional[str] = Query(None, alias="status"),
    format_filter: Optional[str] = Query(None, alias="format"),
    has_streaming: Optional[bool] = None,  # ★ 流式渲染筛选
    has_collision: Optional[bool] = None,  # ★ 碰撞体筛选（行走模式 walk 前置产物）
    converting: Optional[bool] = None,     # ★ 转换中筛选（有 running/queued/paused 任务：碰撞体/LOD/流式）
    created_by: Optional[str] = None,
    homepage_added: Optional[bool] = Query(None, description="仅返回已加入首页配置的模型（后台官网套件管理用）"),
    show_in_gallery: Optional[bool] = Query(None, description="仅返回已加入画廊展示的模型"),
    show_in_mobile: Optional[bool] = Query(None, description="仅返回已同步到手机端 App 的模型（L1 准入）"),
    mobile_visible: Optional[bool] = Query(None, description="仅返回手机端 App 可见的模型（L2 显示）"),
    sort_by: Optional[str] = Query(None, description="排序字段（白名单）：name/category/status/file_size/polygon_count/created_at"),
    sort_order: Optional[str] = Query(None, pattern="^(asc|desc)$", description="排序方向 asc/desc"),
):
    """
    获取模型列表（分页+筛选）
    Get model list with pagination and filters

    ★ 2026-10-15 修复「点击表头排序三角形无效果」：
      此前后端完全不接受 sort 参数（写死 sort_order+created_at 降序），
      前端排序三角形是摆设。现新增白名单排序（防注入/防 500），
      has_streaming 为动态计算列不入白名单（前端已关闭该列排序）。
    """
    try:
        # 构建查询
        query = select(Model3D)
        
        # 应用筛选条件
        if name:
            query = query.where(Model3D.name.ilike(f"%{name}%"))
        # ★ 2026-10-30：「转换中」统计点击后筛选 —— 有 running/queued/partial/paused 任务的模型
        #   （碰撞体 / LOD / 流式 一并算）。用子查询，支持正常分页与总页数。
        if converting is not None:
            from app.models.convert_task import ConvertTask as _CTf
            # ★ 只认「新鲜」的进行中任务（>50 分钟未更新=僵尸，不计入/不筛出），
            #   与 _attach_convert_tasks 的陈旧线一致，避免死任务永久占着「转换中」。
            _busy_ids = (
                select(_CTf.model_id)
                .where(
                    _CTf.status.in_(_LOD_TASK_ACTIVE),
                    _CTf.model_id.isnot(None),
                    _fresh_task_cond(),
                )
            )
            query = query.where(Model3D.id.in_(_busy_ids) if converting else Model3D.id.notin_(_busy_ids))
        if category:
            query = query.where(Model3D.category == category)
        if status_filter:
            query = query.where(Model3D.status == status_filter)
        if format_filter:
            query = query.where(Model3D.format == format_filter)
        if created_by:
            query = query.where(Model3D.created_by == created_by)
        if homepage_added is not None:
            query = query.where(Model3D.homepage_added == homepage_added)
        if show_in_gallery is not None:
            query = query.where(Model3D.show_in_gallery == show_in_gallery)
        if show_in_mobile is not None:
            query = query.where(Model3D.show_in_mobile == show_in_mobile)
        if mobile_visible is not None:
            query = query.where(Model3D.mobile_visible == mobile_visible)

        # 非管理员只能看到已审核通过的模型
        if current_user.role not in ["admin", "editor"]:
            query = query.where(Model3D.status == "approved")

        # ★ 2026-11-23（用户实锤：列表里一堆没法编辑、只能删的半成品）：
        #   默认隐藏「未完成上传」的模型 —— status=pending 且没有海报 ⇒ 说明在向导里
        #   上传后没走完第 2 步拍照就关掉了。它们只该出现在向导「已恢复的草稿」里；
        #   混进列表既不能发布（发布硬性要求海报），用户以为删掉了（向导垃圾桶只移出队列）
        #   却一直挂在库里。显式按 pending 筛选也排除，保证「待审核」计数与列表同口径。
        query = query.where(~_incomplete_draft_cond())

        # ★ 服务端排序（白名单校验，非法字段静默回退默认序）
        #   默认：sort_order 降序（支持拖拽持久化），同权重按 created_at 降序
        sortable_columns = {
            "name": Model3D.name,
            "category": Model3D.category,
            "status": Model3D.status,
            "file_size": Model3D.file_size,
            "polygon_count": Model3D.polygon_count,
            "created_at": Model3D.created_at,
        }
        if sort_by and sort_by in sortable_columns:
            col = sortable_columns[sort_by]
            query = query.order_by(
                col.asc() if sort_order == "asc" else col.desc(),
                Model3D.created_at.desc(),  # 同值稳定序
            )
        else:
            query = query.order_by(Model3D.sort_order.desc(), Model3D.created_at.desc())
        # 注：排序必须挂在 query 上再进 has_streaming 内存过滤分支，
        #     否则该分支（无 SQL 分页）会丢失排序（内存切片沿用 SQL 顺序）
        
        # ★ 提前定义 project_root（has_streaming 筛选需要）
        from pathlib import Path
        current_file = Path(__file__).resolve()
        # backend/app/api/v1/models.py -> backend/app/api/v1 -> backend/app/api -> backend/app -> backend -> project_root
        project_root = current_file.parent.parent.parent.parent.parent
        
        # ★ has_streaming / has_collision 筛选需要在内存中过滤（因为动态计算）
        # 先执行基础查询，再过滤
        # ★ 2026-10-29：把两个动态列合并进同一分支（谓词可独立/同时生效），
        #   默认路径（两个参数都不传）行为与改造前完全一致。
        if has_streaming is not None or has_collision is not None:
            # 获取所有模型（不分页）
            all_result = await db.execute(query)
            all_models = all_result.scalars().all()

            # 过滤（口径统一：streaming=meta.json/lod-meta.json/streaming/stream_url；
            #       collision=磁盘上 scene.voxel.json(+.bin) 或 .collision.glb 存在）
            filtered_models = []
            for model in all_models:
                raw_url = model.model_url or ""
                has_stream = False
                coll_url = None
                if raw_url.startswith("/static-models/"):
                    rel_path = raw_url[len("/static-models/"):]
                    model_file = project_root / "models" / rel_path
                    model_dir = model_file.parent
                    has_stream = _dir_has_streamable(model_dir, model)
                    coll_url = detect_collision_url(
                        resolve_collision_dir(model.id, raw_url) or ""
                    )
                else:
                    has_stream = model.format == "streaming" or bool(model.stream_url)

                if has_streaming is not None and has_streaming != has_stream:
                    continue
                if has_collision is not None and has_collision != bool(coll_url):
                    continue
                filtered_models.append(model)
            
            models = filtered_models
            total = len(filtered_models)
            total_pages = math.ceil(total / page_size) if total > 0 else 0
            
            # 手动分页
            offset = (page - 1) * page_size
            models = models[offset:offset + page_size]
        else:
            # 获取总数
            count_query = select(sa_func.count()).select_from(query.subquery())
            total_result = await db.execute(count_query)
            total = total_result.scalar() or 0
            
            # 分页 - 默认按 sort_order 降序排列（支持拖拽持久化），同权重按创建时间降序
            offset = (page - 1) * page_size
            query = query.order_by(Model3D.sort_order.desc(), Model3D.created_at.desc()).offset(offset).limit(page_size)
            result = await db.execute(query)
            models = result.scalars().all()
            
            # 计算总页数
            total_pages = math.ceil(total / page_size) if total > 0 else 0

        model_responses = []
        for model in models:
            resp = ModelResponse.model_validate(model)
            # 解析 model_url 获取文件目录，检查 meta.json
            raw_url = model.model_url or ""
            if lite:
                # 轻量模式：不碰磁盘（300+ 模型逐个 listdir/exists 是 74s 的真凶）
                resp.has_streaming = model.format == "streaming" or bool(model.stream_url)
            elif raw_url.startswith("/static-models/"):
                rel_path = raw_url[len("/static-models/"):]
                model_file = project_root / "models" / rel_path
                model_dir = model_file.parent
                resp.has_streaming = _dir_has_streamable(model_dir, model)
                # ★ has_lod 必须用解码后的目录探：model_url 是百分号编码串，中文目录
                #   直接拼必然不命中（与 /public 同一修正口径；has_streaming 由
                #   _dir_has_streamable 自带兜底，所以只有这个标记在后台一直显示"未生成"）
                _fs_dir = static_model_dir(raw_url) or model_dir
                # ★ 2026-11-25：按 DB stream_url 目录探 LOD（model_url 可能指向共享目录）
                _base_dir, _, _ = resolve_stream_base(raw_url, model.stream_url)
                resp.has_lod = ((_base_dir or _fs_dir) / "lod-meta.json").exists()
                # ★ 2026-10-29 碰撞体（行走模式）：产物存在即「已就绪」；候选标记读上传时
                #   探针缓存（metadata_json.collision），列表不做 PLY 采样 ⇒ 不拖慢接口。
                meta_rel = rel_path.rsplit("/", 1)[0] if "/" in rel_path else ""
                resp.collision_url = detect_collision_url(
                    resolve_collision_dir(model.id, raw_url)
                )
                resp.has_collision = bool(resp.collision_url)
                _meta = model.metadata_json if isinstance(model.metadata_json, dict) else {}
                _col = _meta.get("collision") if isinstance(_meta.get("collision"), dict) else None
                if _col:
                    resp.collision_meta = _col
                # ★ 现场补齐真实指标（水平占地 / 行走自检），老产物也不会显示"待分析"
                _merge_live_collision_meta(resp, model, raw_url)
            else:
                resp.has_streaming = model.format == "streaming" or bool(model.stream_url)
            model_responses.append(resp)

        if not lite:
            # ★ 2026-10-18：聚合 LOD 转换状态（上传自动/行内/批量三路单一真源，见 _attach_lod_tasks）
            await _attach_lod_tasks(db, model_responses)
            # ★ 2026-10-29：聚合碰撞体生成任务状态（ConvertTask.target_format='collision'）
            await _attach_collision_tasks(db, model_responses)

        return ModelListResponse(
            data=model_responses,
            total=total,
            page=page,
            page_size=page_size,
            total_pages=total_pages,
        )
    except Exception as e:
        logger.error(f"Failed to list models: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"Failed to list models: {str(e)}"
        )


@router.get("/{model_id}/snapshot")
async def get_model_snapshot(
    model_id: str,
    db: AsyncSession = Depends(get_db),
):
    """
    获取模型已保存的镜头与海报（免登录，供手机端 viewer 加载时还原机位）
    返回 thumbnail_url、camera_params、model_url、stream_url，离线/无数据时返回空字段。
    """
    result = await db.execute(
        select(Model3D).where(Model3D.id == model_id, Model3D.status == "approved")
    )
    model = result.scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=404, detail="Model not found")

    return {
        "id": model.id,
        "name": model.name,
        "display_name": model.display_name,
        "thumbnail_url": model.thumbnail_url or "",
        "camera_params": model.camera_params or "",
        "model_url": model.model_url or "",
        "stream_url": model.stream_url or "",
        "format": model.format,
        "has_streaming": bool(model.stream_url) or (model.format == "streaming"),
    }


# 统计接口含"逐模型文件系统探测"（streamable/碰撞体），303 个模型约 2s；仪表盘/通知轮询用不到毫秒级新鲜度。
# 10s TTL 缓存：同一进程内复用，避免每开一次页面就把全量文件探测跑一遍（只读统计，不影响业务数据）。
_MODEL_STATS_CACHE: dict = {"ts": 0.0, "data": None}
_MODEL_STATS_TTL = 10.0


@router.get("/stats")
async def get_model_stats(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    获取模型统计信息
    Get model statistics
    """
    import time as _t
    _cached = _MODEL_STATS_CACHE.get("data")
    if _cached is not None and (_t.time() - float(_MODEL_STATS_CACHE.get("ts") or 0)) <= _MODEL_STATS_TTL:
        return dict(_cached)
    # ★ 定义 project_root
    from pathlib import Path
    current_file = Path(__file__).resolve()
    # backend/app/api/v1/models.py -> backend/app/api/v1 -> backend/app/api -> backend/app -> backend -> project_root
    project_root = current_file.parent.parent.parent.parent.parent
    
    # 使用异步查询
    total_result = await db.execute(
        select(func.count(Model3D.id)).where(~_incomplete_draft_cond())
    )
    total = total_result.scalar() or 0
    
    pending_result = await db.execute(
        select(func.count(Model3D.id)).where(Model3D.status == "pending", ~_incomplete_draft_cond())
    )
    pending = pending_result.scalar() or 0
    
    approved_result = await db.execute(
        select(func.count(Model3D.id)).where(Model3D.status == "approved")
    )
    approved = approved_result.scalar() or 0
    
    rejected_result = await db.execute(
        select(func.count(Model3D.id)).where(Model3D.status == "rejected")
    )
    rejected = rejected_result.scalar() or 0
    
    archived_result = await db.execute(
        select(func.count(Model3D.id)).where(Model3D.status == "archived")
    )
    archived = archived_result.scalar() or 0
    
    disabled_result = await db.execute(
        select(func.count(Model3D.id)).where(Model3D.status == "disabled")
    )
    disabled = disabled_result.scalar() or 0
    
    # 按分类统计（★ 2026-11-23：与 total/pending 同口径，排除「未完成上传」的草稿，
    #   否则列表看不到它们，分类数/总大小却把它们算进去 ⇒ 数字对不上）
    category_result = await db.execute(
        select(Model3D.category, func.count(Model3D.id))
        .where(~_incomplete_draft_cond())
        .group_by(Model3D.category)
    )
    by_category = {cat: count for cat, count in category_result.all()}
    
    # 总文件大小（同上口径）
    size_result = await db.execute(
        select(func.sum(Model3D.file_size)).where(~_incomplete_draft_cond())
    )
    total_size = size_result.scalar() or 0
    
    # ★ 流式模型统计（需要动态计算）
    all_models_result = await db.execute(
        select(Model3D).where(Model3D.status == "approved")
    )
    all_models = all_models_result.scalars().all()
    streaming_count = 0
    collision_count = 0
    for model in all_models:
        raw_url = model.model_url or ""
        if raw_url.startswith("/static-models/"):
            rel_path = raw_url[len("/static-models/"):]
            model_file = project_root / "models" / rel_path
            model_dir = model_file.parent
            if _dir_has_streamable(model_dir, model):
                streaming_count += 1
            # ★ 2026-10-29 碰撞体模型统计（行走模式）：顺手在同一次遍历里算，零额外查询
            if detect_collision_url(resolve_collision_dir(model.id, raw_url)):
                collision_count += 1
        elif model.format == "streaming" or bool(model.stream_url):
            streaming_count += 1
    
    # ★ 2026-10-30：转换中模型数（有 running/queued/partial/paused 任务的模型，去重）——顶部统计卡
    try:
        from app.models.convert_task import ConvertTask as _CTc
        converting_result = await db.execute(
            select(func.count(sa_func.distinct(_CTc.model_id))).where(
                _CTc.status.in_(_LOD_TASK_ACTIVE),
                _CTc.model_id.isnot(None),
                _fresh_task_cond(),
            )
        )
        converting = converting_result.scalar() or 0
    except Exception as _e:  # noqa: BLE001 —— 迁移未执行等情况下不影响其它统计
        logger.warning(f"[models] 转换中统计失败: {_e}")
        converting = 0

    _out = {
        "total": total,
        "pending": pending,
        "approved": approved,
        "rejected": rejected,
        "archived": archived,
        "disabled": disabled,
        "streaming": streaming_count,  # ★ 流式模型数量
        "collision": collision_count,  # ★ 碰撞体模型数量（已就绪，可直接走行走模式）
        "converting": converting,      # ★ 转换中模型数量（碰撞体/LOD/流式用户可见）
        "byCategory": by_category,
        "totalSize": total_size,
    }
    try:
        _MODEL_STATS_CACHE["ts"] = _t.time()
        _MODEL_STATS_CACHE["data"] = dict(_out)
    except Exception:  # noqa: BLE001
        pass
    return _out


@router.get("/drafts")
async def list_model_drafts(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin", "editor")),
):
    """待完善/待发布模型（上传向导中断后的恢复源）

    判定：**所有 status='pending' 的模型**（= 还没发布的一律算"待提交任务"）。
    ★ 2026-11-12 修复：旧实现只取「无海报」的 pending ⇒ 用户在第 2 步**存完海报**再关掉，
      这个模型就从恢复源里消失（前端 syncServerDrafts 还会用服务端列表覆盖本地草稿），
      表现为"第 2 步退出就没有了"。海报/介绍是否齐只是"还能不能发布"的门槛，不是"是否待提交"。
    —— 与浏览器 localStorage 无关，换设备/清缓存/掉线都能接着填。
    注意：本路由必须注册在 /{model_id} 之前，否则会被动态段吞掉。
    """

    stmt = (
        select(Model3D)
        .where(Model3D.status == "pending")
        .order_by(Model3D.created_at.desc())
        .limit(200)
    )
    rows = (await db.execute(stmt)).scalars().all()
    data = [{
        "id": m.id,
        "name": m.name,
        "description": m.description,
        "category": m.category,
        "format": m.format,
        "modelUrl": m.model_url,
        "streamUrl": m.stream_url,
        "thumbnailUrl": m.thumbnail_url,
        "metadataJson": m.metadata_json,
        "cameraParams": m.camera_params,
        "createdAt": m.created_at.isoformat() if m.created_at else None,
    } for m in rows]
    return {"data": data, "total": len(data)}


@router.get("/{model_id}", response_model=ModelResponse)
async def get_model(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    获取单个模型详情
    Get single model details
    """
    result = await db.execute(
        select(Model3D).where(Model3D.id == model_id)
    )
    model = result.scalar_one_or_none()
    
    if not model:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Model not found"
        )
    
    # 权限检查：非管理员只能查看已审核通过的模型
    if current_user.role not in ["admin", "editor"] and model.status != "approved":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Insufficient permissions to view this model"
        )

    # ★ 2026-10-30：详情接口补齐与列表同一套动态字段（流式 / LOD / 碰撞体 + 任务状态）。
    #   原因：编辑弹窗打开后会每 3s 轮询本接口让「生成中进度 / 产物大小耗时 / 判定清单」实时刷新；
    #   若这里只返回裸 ModelResponse，碰撞字段会是默认值 False ⇒ 每轮都把面板刷回「未生成」。
    resp = ModelResponse.model_validate(model)
    raw_url = model.model_url or ""
    if raw_url.startswith("/static-models/"):
        from pathlib import Path as _Path
        _project_root = _Path(__file__).resolve().parent.parent.parent.parent.parent
        rel_path = raw_url[len("/static-models/"):]
        model_dir = (_project_root / "models" / rel_path).parent
        resp.has_streaming = _dir_has_streamable(model_dir, model)
        # ★ 同 /public：探盘必须解码（中文目录用编码路径拼必然不命中）
        _fs_dir = static_model_dir(raw_url) or model_dir
        # ★ 2026-11-25：按 DB stream_url 目录探 LOD（model_url 可能指向共享目录）
        _base_dir, _, _ = resolve_stream_base(raw_url, model.stream_url)
        _base_dir = _base_dir or _fs_dir
        resp.has_lod = (_base_dir / "lod-meta.json").exists()
        resp.lod_size_bytes = lod_bundle_bytes(_base_dir) or None
        resp.collision_url = detect_collision_url(resolve_collision_dir(model.id, raw_url))
        resp.has_collision = bool(resp.collision_url)
        _meta = model.metadata_json if isinstance(model.metadata_json, dict) else {}
        _col = _meta.get("collision") if isinstance(_meta.get("collision"), dict) else None
        if _col:
            resp.collision_meta = _col
        await _merge_live_collision_meta_now(resp, model, raw_url)   # ★ 详情：命中缓存立即用，未命中等一次
    else:
        resp.has_streaming = model.format == "streaming" or bool(model.stream_url)

    await _attach_collision_tasks(db, [resp])
    await _attach_lod_tasks(db, [resp])
    return resp


@router.get("/{model_id}/viewer-settings")
async def get_model_viewer_settings(
    model_id: str,
    db: AsyncSession = Depends(get_db),
):
    """
    返回 viewer26 引擎用的 settings.json（含 annotations 标注）。

    viewer26 通过 ?settings={url} 参数加载此 JSON。
    标注数据从模型 metadata_json.annotations 读取，自动转换为 viewer26 格式：
      { position: [x,y,z], title: str, text: str }

    用于标注编辑器页面（/annotation-editor）iframe 加载 viewer26 引擎。
    """
    result = await db.execute(
        select(Model3D).where(Model3D.id == model_id)
    )
    model = result.scalar_one_or_none()

    if not model:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Model not found"
        )

    # ★ 默认 settings.json 结构（viewer26 v2 格式）
    settings = {
        "version": 2,
        "tonemapping": "aces",
        "highPrecisionRendering": False,
        "background": {"color": [0, 0, 0]},
        "postEffectSettings": {
            "sharpness": {"enabled": True, "amount": 0.3},
            "bloom": {"enabled": True, "intensity": 0.2, "blurLevel": 2},
            "grading": {"enabled": False, "brightness": 0, "contrast": 1, "saturation": 1, "tint": [1, 1, 1]},
            "vignette": {"enabled": True, "intensity": 0.15, "inner": 0.3, "outer": 0.75, "curvature": 1},
            "fringing": {"enabled": False, "intensity": 0.5},
        },
        "animTracks": [],
        "cameras": [],
        "annotations": [],
        "startMode": "default",
    }

    # ★ 标注数据：表优先（model_annotations），表为空再回退 metadata_json.annotations（向后兼容）
    raw_annotations = await _load_active_annotations(db, model_id)
    if not raw_annotations:
        meta = model.metadata_json or {}
        raw_annotations = meta.get("annotations", []) if isinstance(meta, dict) else []
    if isinstance(raw_annotations, list):
        for a in raw_annotations:
            if not isinstance(a, dict):
                continue
            pos = a.get("position") or [0, 0, 0]
            if not (isinstance(pos, list) and len(pos) == 3):
                pos = [0, 0, 0]
            settings["annotations"].append({
                "position": [float(pos[0]), float(pos[1]), float(pos[2])],
                "title": str(a.get("title") or "标注"),
                "text": str(a.get("description") or a.get("text") or ""),
            })

    # ★ 如果 metadata_json.renderConfig 有 camera/transform 等也合并
    meta = model.metadata_json or {}
    render_config = meta.get("renderConfig", {}) if isinstance(meta, dict) else {}
    if isinstance(render_config, dict):
        if render_config.get("camera"):
            settings["cameras"] = [render_config["camera"]]

    # ★ 设置正确的响应头（允许跨域 iframe 加载）
    from fastapi.responses import JSONResponse
    return JSONResponse(
        content=settings,
        headers={
            "Cache-Control": "no-cache, no-store, must-revalidate",
            "Access-Control-Allow-Origin": "*",
        },
    )


def _norm_float(v, default=None):
    """把 int/float/数字字符串统一转 float；非法/None 返回 default。"""
    if v is None:
        return default
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return float(v)
    try:
        return float(str(v))
    except (TypeError, ValueError):
        return default


def _norm_int(v, default=0):
    """把 int/数字字符串统一转 int；非法/None 返回 default。"""
    if v is None:
        return default
    if isinstance(v, (int, float)) and not isinstance(v, bool):
        return int(v)
    try:
        return int(str(v))
    except (TypeError, ValueError):
        return default


def _norm_iso(v) -> Optional[str]:
    """把 datetime / None 统一为 ISO8601 UTC 字符串（P0-7 乐观锁基线）。"""
    if v is None:
        return None
    if isinstance(v, str):
        return v
    try:
        return v.strftime("%Y-%m-%dT%H:%M:%SZ")
    except Exception:
        return str(v)


def _parse_iso_baseline(v: Optional[str]):
    """把客户端传回的 version 基线解析为 naive UTC datetime，便于与 model.updated_at 比较。"""
    if not v:
        return None
    try:
        s = v.replace("Z", "+00:00")
        dt = datetime.fromisoformat(s)
        return dt.replace(tzinfo=None)
    except Exception:
        return None


async def _load_active_annotations(db: AsyncSession, model_id: str) -> list:
    """读取模型活跃标注（软删除外），按 sort_order/id 排序，返回前端 payload 列表。
    表尚未建（生产未跑迁移/首次启动）时兜底返回空，绝不 500 拖垮 viewer。"""
    try:
        res = await db.execute(
            select(Annotation).where(
                Annotation.model_id == model_id,
                Annotation.deleted_at.is_(None),
            ).order_by(Annotation.sort_order, Annotation.id)
        )
        return [r.to_payload() for r in res.scalars().all()]
    except (NoSuchTableError, OperationalError, ProgrammingError, DataError) as e:
        logger.warning(f"[annotations] model_annotations 表暂不可用，回退空列表: {e}")
        return []


@router.get("/{model_id}/annotations", response_model=AnnotationResponse)
async def list_annotations(
    model_id: str,
    db: AsyncSession = Depends(get_db),
):
    """
    读取模型标注（公开，已发布模型可被 showcase / viewer26 读取）。
    表优先；表为空再回退 metadata_json.annotations（向后兼容，直至 P5 完全切表）。
    """
    model = (await db.execute(select(Model3D).where(Model3D.id == model_id))).scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Model not found")
    items = await _load_active_annotations(db, model_id)
    if not items and isinstance(model.metadata_json, dict):
        items = model.metadata_json.get("annotations", []) or []
    # ★ P0-7 乐观锁：返回模型 updated_at 基线，客户端保存时原样回传以检测并发冲突
    return AnnotationResponse(success=True, total=len(items), data=items, version=_norm_iso(model.updated_at))


@router.put("/{model_id}/annotations", response_model=AnnotationResponse)
async def replace_annotations(
    model_id: str,
    payload: AnnotationBulkUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    整集替换（编辑器保存）。单事务：upsert 传入项 + 软删本模型中缺失项。
    ★ P0-7 乐观锁：若 payload.version 与模型当前 updated_at 不一致（他人已保存），返回 409 冲突；
    成功保存后推进模型 updated_at 并返回新基线，客户端下次保存原样回传。
    """
    model = (await db.execute(select(Model3D).where(Model3D.id == model_id))).scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Model not found")
    # 权限校验：与 update_model 一致——只能改自己创建的模型，除非是管理员或编辑者
    if model.created_by != current_user.id and current_user.role not in ("admin", "editor"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient permissions")

    # ★ P0-7 乐观锁：基线比对（仅当客户端传了 version）。纳 naive UTC 比较，规避 PG/SQLite 时区差异。
    baseline = payload.version
    if baseline:
        cur = model.updated_at
        if cur is not None:
            cur_dt = cur.replace(tzinfo=None) if getattr(cur, "tzinfo", None) else cur
            base_dt = _parse_iso_baseline(baseline)
            if base_dt is not None and cur_dt > base_dt:
                raise HTTPException(
                    status_code=status.HTTP_409_CONFLICT,
                    detail={
                        "error": "conflict",
                        "message": "标注已被他人更新，请重新载入后再保存（或以我的为准强制覆盖）",
                        "server_version": _norm_iso(cur),
                    },
                )

    incoming_ids: set = set()
    for item in payload.items:
        if not isinstance(item, dict):
            continue
        aid = str(item.get("id") or uuid.uuid4())
        if aid in incoming_ids:
            continue  # 防同一 id 多次出现 → 同 id 插入多条活跃行（脏数据）
        incoming_ids.add(aid)
        existing = (await db.execute(
            select(Annotation).where(
                Annotation.model_id == model_id,
                Annotation.annotation_id == aid,
                Annotation.deleted_at.is_(None),
            )
        )).scalar_one_or_none()
        if existing:
            existing.data = item
            existing.parent_id = item.get("parentId")
            existing.level = _norm_int(item.get("level"))
            existing.kind = str(item.get("type") or "pin")
            existing.min_dist = _norm_float(item.get("minDist"))
            existing.max_dist = _norm_float(item.get("maxDist"))
            existing.sort_order = _norm_int(item.get("sortOrder"))
            existing.version = (existing.version or 1) + 1
            existing.deleted_at = None
            existing.updated_at = func.now()
        else:
            db.add(Annotation(
                annotation_id=aid, model_id=model_id, tenant_id=model.tenant_id,
                parent_id=item.get("parentId"),
                level=_norm_int(item.get("level")),
                kind=str(item.get("type") or "pin"),
                min_dist=_norm_float(item.get("minDist")),
                max_dist=_norm_float(item.get("maxDist")),
                sort_order=_norm_int(item.get("sortOrder")),
                data=item, created_by=str(current_user.id), version=1,
            ))

    # 软删本模型中不在传入集内的活跃标注（空传入集=清空全部；显式分支避免依赖
    # SQLAlchemy 空集合 notin_ 的方言语义）
    soft_delete = Annotation.__table__.update().where(
        Annotation.model_id == model_id,
        Annotation.deleted_at.is_(None),
    )
    if incoming_ids:
        soft_delete = soft_delete.where(Annotation.annotation_id.notin_(list(incoming_ids)))
    await db.execute(soft_delete.values(deleted_at=func.now()))
    # ★ P0-7 乐观锁：推进模型版本基线（供下次保存 CAS 比对）
    new_version = datetime.utcnow()
    model.updated_at = new_version
    await db.flush()
    items = await _load_active_annotations(db, model_id)
    return AnnotationResponse(
        success=True,
        total=len(items),
        data=items,
        version=_norm_iso(new_version),
    )


@router.post("/{model_id}/annotations", response_model=AnnotationResponse)
async def add_annotation(
    model_id: str,
    item: Dict[str, Any],
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """新增单条标注（后台/编辑器增量添加）。"""
    model = (await db.execute(select(Model3D).where(Model3D.id == model_id))).scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Model not found")
    if model.created_by != current_user.id and current_user.role not in ("admin", "editor"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient permissions")
    aid = str(item.get("id") or uuid.uuid4())
    # 幂等：同 id 已存在活跃标注则更新（避免 POST 重复产生同 id 多行）
    existing = (await db.execute(
        select(Annotation).where(
            Annotation.model_id == model_id,
            Annotation.annotation_id == aid,
            Annotation.deleted_at.is_(None),
        )
    )).scalar_one_or_none()
    if existing:
        existing.data = item
        existing.parent_id = item.get("parentId")
        existing.level = _norm_int(item.get("level"))
        existing.kind = str(item.get("type") or "pin")
        existing.min_dist = _norm_float(item.get("minDist"))
        existing.max_dist = _norm_float(item.get("maxDist"))
        existing.sort_order = _norm_int(item.get("sortOrder"))
        existing.version = (existing.version or 1) + 1
        existing.updated_at = func.now()
    else:
        db.add(Annotation(
            annotation_id=aid, model_id=model_id, tenant_id=model.tenant_id,
            parent_id=item.get("parentId"),
            level=_norm_int(item.get("level")),
            kind=str(item.get("type") or "pin"),
            min_dist=_norm_float(item.get("minDist")),
            max_dist=_norm_float(item.get("maxDist")),
            sort_order=_norm_int(item.get("sortOrder")),
            data=item, created_by=str(current_user.id), version=1,
        ))
    await db.flush()
    items = await _load_active_annotations(db, model_id)
    return AnnotationResponse(success=True, total=len(items), data=items)


@router.delete("/{model_id}/annotations/{annotation_id}", response_model=AnnotationResponse)
async def delete_annotation(
    model_id: str,
    annotation_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """软删单条标注。"""
    model = (await db.execute(select(Model3D).where(Model3D.id == model_id))).scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Model not found")
    if model.created_by != current_user.id and current_user.role not in ("admin", "editor"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient permissions")
    await db.execute(
        Annotation.__table__.update().where(
            Annotation.model_id == model_id,
            Annotation.annotation_id == annotation_id,
            Annotation.deleted_at.is_(None),
        ).values(deleted_at=func.now())
    )
    await db.flush()
    items = await _load_active_annotations(db, model_id)
    return AnnotationResponse(success=True, total=len(items), data=items)


# ============ 发布快照（Phase 4 · 商业化闭环） ============
# 发布 = 把当前 model_annotations 表标注快照进 models_3d.metadata_json.published（JSON，零迁移），
# 供只读展示页 /view/:modelId 读取（annotation:sync 下发）；并写审计日志（action=publish）。

@router.post("/{model_id}/publish")
async def publish_model(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """发布模型标注快照：annotations 快照 → metadata_json.published，写审计日志。"""
    model = (await db.execute(select(Model3D).where(Model3D.id == model_id))).scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Model not found")
    if model.created_by != current_user.id and current_user.role not in ("admin", "editor"):
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Insufficient permissions")

    annotations = await _load_active_annotations(db, model_id)
    meta = dict(model.metadata_json or {})
    prev_version = int((meta.get("published") or {}).get("version", 0))
    snapshot = {
        "annotations": annotations,
        "published_by": current_user.username,
        "published_at": datetime.now(timezone.utc).isoformat(),
        "version": prev_version + 1,
    }
    meta["published"] = snapshot
    model.metadata_json = meta
    await db.flush()

    await _log_action(
        db, current_user, action="publish", target_type="model",
        target_id=model.id, target_name=model.name,
        status="published", detail=f"version={snapshot['version']}, annotations={len(annotations)}",
    )
    await db.commit()
    return {"success": True, "published": snapshot}


@router.get("/{model_id}/published")
async def get_published_model(
    model_id: str,
    db: AsyncSession = Depends(get_db),
):
    """读取发布快照（无鉴权，供展示页 / 嵌入 iframe 只读访问）。未发布返回 404。"""
    model = (await db.execute(select(Model3D).where(Model3D.id == model_id))).scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Model not found")
    published = (model.metadata_json or {}).get("published")
    if not published:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Not published yet")
    return {"success": True, "published": published}


@router.post("/", response_model=ModelResponse, status_code=status.HTTP_201_CREATED)
async def create_model(
    model_data: ModelCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
    _: bool = Depends(require_model_quota),
):
    """
    创建新模型
    Create new 3D model
    """
    # 写入租户ID（如果当前用户关联了租户）
    tenant_id = current_user.tenant_id
    new_model = Model3D(
        name=model_data.name,
        description=model_data.description,
        category=str(model_data.category),
        format=model_data.format.value,
        model_url=model_data.model_url,
        thumbnail_url=model_data.thumbnail_url,
        file_size=model_data.file_size,
        polygon_count=model_data.polygon_count,
        texture_count=model_data.texture_count,
        tags=model_data.tags,
        metadata_json=model_data.metadata_json,
        created_by=current_user.id,
        tenant_id=tenant_id,  # 租户隔离
        status="pending",  # 新建模型默认为待审核状态
    )
    
    db.add(new_model)
    await db.flush()
    await db.refresh(new_model)
    # 不手动commit，由 get_db 依赖自动处理
    
    logger.info(f"Model created: {new_model.name} by {current_user.username}")

    await _log_action(
        db, current_user, "upload", "model", str(new_model.id),
        new_model.name or new_model.id, status="pending",
        detail=f"通过表单创建模型，format={new_model.format}",
    )

    return ModelResponse.model_validate(new_model)


@router.put("/{model_id}", response_model=ModelResponse)
async def update_model(
    model_id: str,
    model_data: ModelUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    更新模型信息
    Update model information
    """
    result = await db.execute(
        select(Model3D).where(Model3D.id == model_id)
    )
    model = result.scalar_one_or_none()
    
    if not model:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Model not found"
        )
    
    # 权限检查：只能修改自己创建的模型，除非是管理员或编辑者
    if (
        model.created_by != current_user.id
        and current_user.role not in ["admin", "editor"]
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Insufficient permissions"
        )
    
    # 更新字段
    update_data = model_data.model_dump(exclude_unset=True)
    
    for key, value in update_data.items():
        setattr(model, key, value)
    
    await db.flush()
    await db.refresh(model)
    
    logger.info(f"Model updated: {model.name} by {current_user.username}")

    # 仅当状态/关键字段变化时记录审计日志，避免频繁编辑产生噪音
    changed_status = update_data.get("status")
    if changed_status and changed_status != getattr(model, "_previous_status", None):
        action = "approve" if changed_status == "approved" else "reject" if changed_status == "rejected" else "update"
        await _log_action(
            db, current_user, action, "model", model_id,
            model.name or model_id, status=changed_status,
            detail=f"模型状态变更为 {changed_status}",
        )
    elif any(k in update_data for k in ("name", "display_name", "category", "tags", "model_url")):
        await _log_action(
            db, current_user, "update", "model", model_id,
            model.name or model_id, status=model.status,
            detail="更新模型基础信息",
        )

    return ModelResponse.model_validate(model)


async def _cascade_convert_tasks(db: AsyncSession, model_id: str) -> tuple:
    """删除模型时级联清理 convert_tasks：先终止在跑任务，再删记录。

    ★ 2026-11-12：之前只删 models_3d 行，正在跑的 auto-lod 会永远停在 running
    （巡检报"僵尸任务"，实测 3 条孤儿），建造线程还继续往 models/converted 写无人引用的半成品。
    返回 (删除记录数, 终止在跑任务数)。
    """
    from sqlalchemy import text as _sqltext
    try:
        task_rows = (await db.execute(
            _sqltext("SELECT task_id, status FROM convert_tasks WHERE model_id=:mid"),
            {"mid": model_id})).fetchall()
    except Exception as e:  # noqa: BLE001 —— 表不存在/读失败不阻断删除主流程，但要留痕
        logger.warning(f"[delete_model] 读取转换任务失败（跳过级联）：{type(e).__name__}: {e}")
        return 0, 0
    canceled = 0
    for tid, tst in task_rows:
        if tst in ("running", "partial", "queued", "pending"):
            try:
                from app.api.v1.model_convert import cancel_task as _cancel_convert_task
                await _cancel_convert_task(tid)
                canceled += 1
            except Exception as e:  # noqa: BLE001
                logger.warning(f"[delete_model] 终止任务 {tid} 失败：{type(e).__name__}: {e}")
    n_tasks = 0
    try:
        n_tasks = (await db.execute(
            _sqltext("DELETE FROM convert_tasks WHERE model_id=:mid"), {"mid": model_id})).rowcount or 0
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[delete_model] 级联清理任务记录失败：{type(e).__name__}: {e}")
    return n_tasks, canceled


@router.delete("/{model_id}", status_code=status.HTTP_204_NO_CONTENT)
async def delete_model(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    删除模型
    Delete 3D model
    """
    result = await db.execute(
        select(Model3D).where(Model3D.id == model_id)
    )
    model = result.scalar_one_or_none()
    
    if not model:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Model not found"
        )
    
    # 权限检查：只能删除自己创建的模型，除非是管理员
    if model.created_by != current_user.id and current_user.role != "admin":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Insufficient permissions"
        )
    
    await _log_action(
        db, current_user, "delete", "model", model_id,
        model.name or model_id, status=model.status,
        detail=f"删除模型，format={model.format}",
    )

    # ★ 2026-11-12：删模型必须级联清理转换任务（含终止在跑的建造）。
    #   否则任务会永久停在 running ⇒ 巡检报"僵尸任务"（实测 3 条孤儿），
    #   而且建造线程还会继续往 models/converted 里写没人引用的半成品。
    n_tasks, canceled = await _cascade_convert_tasks(db, model_id)
    if n_tasks or canceled:
        logger.info(f"[delete_model] {model.name}: 清理转换任务 {n_tasks} 条"
                    f"（其中终止在跑任务 {canceled} 个）")

    await db.delete(model)

    logger.info(f"Model deleted: {model.name} by {current_user.username}")

    return None


def _publish_blockers(model: Model3D) -> list[str]:
    """审核通过前的必填校验：海报(缩略图) + 详细介绍。

    —— 前端展示卡会直接吃 thumbnail_url；缺海报就是"骰子占位图"，所以后端必须兜底。
    """
    # 详细介绍改为选填（批量上传不必每次写）；海报仍必填，否则前台是占位图
    miss: list[str] = []
    if not (model.thumbnail_url or "").strip():
        miss.append("缺开场画面/海报")
    return miss


@router.post("/{model_id}/review", response_model=ModelResponse)
async def review_model(
    model_id: str,
    review_data: ModelReviewRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin", "editor")),
):
    """
    审核模型（仅管理员和编辑者）
    Review model (admin and editor only)
    """
    result = await db.execute(
        select(Model3D).where(Model3D.id == model_id)
    )
    model = result.scalar_one_or_none()
    
    if not model:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Model not found"
        )
    
    if review_data.status == ModelStatus.APPROVED:
        blockers = _publish_blockers(model)
        if blockers:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="未填写完整，不能审核通过：" + "、".join(blockers),
            )

    # 更新审核信息
    model.status = review_data.status.value
    model.reviewed_by = current_user.id
    model.reviewed_at = datetime.utcnow()
    
    if review_data.status == ModelStatus.REJECTED and review_data.rejection_reason:
        model.rejection_reason = review_data.rejection_reason
    elif review_data.status != ModelStatus.REJECTED:
        model.rejection_reason = None
    
    await db.flush()
    await db.refresh(model)
    
    logger.info(f"Model reviewed: {model.name} -> {model.status} by {current_user.username}")

    action = "approve" if review_data.status == ModelStatus.APPROVED else "reject" if review_data.status == ModelStatus.REJECTED else "review"
    await _log_action(
        db, current_user, action, "model", model_id,
        model.name or model_id, status=model.status,
        detail=review_data.rejection_reason if review_data.rejection_reason else None,
    )

    return ModelResponse.model_validate(model)


class BatchVisibilityIn(BaseModel):
    """批量设置可见性（单用途，避免用 PUT /{id} 全量覆盖造成字段丢失）"""
    ids: List[str] = Field(..., min_length=1, max_length=50)
    field: str = Field(..., description="show_in_gallery | show_in_mobile | mobile_visible | show_on_homepage")
    value: bool = True
    dry_run: bool = True


_VIS_FIELDS = {"show_in_gallery", "show_in_mobile", "mobile_visible", "show_on_homepage"}


@router.post("/batch-visibility", summary="批量设置模型可见性（默认 dry_run，需显式 apply）")
async def batch_visibility(
    req: BatchVisibilityIn,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """只改一个可见性字段；`dry_run=True` 只预览 from→to，不落库。

    安全：字段白名单 + 最多 50 条 + 管理员；绝不整行覆盖（防丢字段）。
    """
    if req.field not in _VIS_FIELDS:
        raise HTTPException(status_code=400, detail=f"不支持的字段：{req.field}")
    rows = (await db.execute(select(Model3D).where(Model3D.id.in_(req.ids)))).scalars().all()
    preview, changed = [], 0
    for r in rows:
        cur = bool(getattr(r, req.field, False))
        preview.append({"id": r.id, "name": r.name, "from": cur, "to": bool(req.value)})
        if (not req.dry_run) and cur != bool(req.value):
            setattr(r, req.field, bool(req.value))
            changed += 1
    if not req.dry_run:
        await db.commit()
    return {"dry_run": req.dry_run, "matched": len(rows), "changed": changed,
            "field": req.field, "preview": preview}


@router.post("/batch-delete")
async def batch_delete_models(
    ids: list[str],
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    批量删除模型（管理员）
    Batch delete models (admin only)
    """
    result = await db.execute(
        select(Model3D).where(Model3D.id.in_(ids))
    )
    models = result.scalars().all()

    if not models:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No models found with provided IDs"
        )

    for model in models:
        # 先记录审计日志再删除
        await _log_action(
            db, current_user, "delete", "model", str(model.id),
            model.name or str(model.id), status=model.status,
            detail=f"批量删除，format={model.format}",
        )

        # 删除模型文件（如果是 models/ 目录下的）
        old_url = model.model_url or ''
        if old_url.startswith('/static-models/'):
            current_dir = os.path.dirname(os.path.abspath(__file__))
            # ★ 2026-08-24 修复: os.path.dirname(abspath(__file__)) 已剥掉文件名，
            #   current_dir=backend/app/api/v1, 上溯4层即到项目根 web3D/。
            #   此前误写5层 → project_root=D:/HBuilderProjects → 文件落错盘 models/ → /static-models 404。
            project_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(current_dir))))
            models_dir = os.path.join(project_root, "models")
            old_filename = urllib.parse.unquote(old_url[len('/static-models/'):])
            old_path = os.path.join(models_dir, old_filename)
            if os.path.exists(old_path):
                try:
                    os.remove(old_path)
                except Exception as e:
                    logger.warning(f"Failed to remove file {old_path}: {e}")

        await db.delete(model)

    logger.info(f"Batch deleted {len(models)} models by {current_user.username}")

    return {"message": f"成功删除 {len(models)} 个模型"}


@router.post("/batch-review")
async def batch_review(
    review_data: BatchReviewRequest,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin", "editor")),
):
    """
    批量审核模型
    Batch review models
    """
    result = await db.execute(
        select(Model3D).where(Model3D.id.in_(review_data.ids))
    )
    models = result.scalars().all()
    
    if not models:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="No models found with provided IDs"
        )
    
    skipped: list[dict] = []
    approved_ids: list[str] = []
    for model in models:
        if review_data.status == ModelStatus.APPROVED:
            blockers = _publish_blockers(model)
            if blockers:
                skipped.append({"id": str(model.id), "name": model.name, "reason": "、".join(blockers)})
                continue
        model.status = review_data.status.value
        model.reviewed_by = current_user.id
        model.reviewed_at = datetime.utcnow()

        if review_data.status == ModelStatus.REJECTED and review_data.rejection_reason:
            model.rejection_reason = review_data.rejection_reason
        elif review_data.status != ModelStatus.REJECTED:
            model.rejection_reason = None

        action = "approve" if review_data.status == ModelStatus.APPROVED else "reject" if review_data.status == ModelStatus.REJECTED else "review"
        await _log_action(
            db, current_user, action, "model", str(model.id),
            model.name or str(model.id), status=model.status,
            detail=review_data.rejection_reason if review_data.rejection_reason else None,
        )
        if review_data.status == ModelStatus.APPROVED:
            approved_ids.append(str(model.id))

    logger.info(f"Batch review performed on {len(models)} models by {current_user.username} (skipped {len(skipped)})")

    return {
        "message": f"Successfully reviewed {len(models) - len(skipped)} models",
        "approved": approved_ids,
        "skipped": skipped,
    }


@router.patch("/{model_id}/archive")
async def archive_model(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    归档模型（仅管理员）
    Archive model (admin only)
    """
    result = await db.execute(
        select(Model3D).where(Model3D.id == model_id)
    )
    model = result.scalar_one_or_none()
    
    if not model:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Model not found"
        )
    
    model.status = "archived"
    
    logger.info(f"Model archived: {model.name} by {current_user.username}")
    
    return {"message": "Model archived successfully"}


@router.patch("/{model_id}/toggle-visibility")
async def toggle_model_visibility(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    切换模型可见性（启用/禁用）
    只有已审核通过的模型可以切换
    """
    result = await db.execute(
        select(Model3D).where(Model3D.id == model_id)
    )
    model = result.scalar_one_or_none()
    
    if not model:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Model not found"
        )
    
    if model.status == "approved":
        model.status = "disabled"
    elif model.status == "disabled":
        model.status = "approved"
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="只能切换启用/禁用状态的模型（当前状态：{model.status}）"
        )
    
    model.reviewed_by = current_user.id
    model.reviewed_at = datetime.utcnow()
    
    logger.info(f"Model visibility toggled: {model.name} -> {model.status} by {current_user.username}")
    
    return {"message": "可见性已切换", "status": model.status}


async def _converted_dir_used_by_others(db: AsyncSession, model_id: str, dirname: str) -> bool:
    """`converted/<dirname>/` 是否还被**其它**模型行引用（model_url / stream_url / fallback）。

    ★ 2026-10-31 审查修复：converted 产物目录按「源文件主名」命名，本库实测存在 6 对
      分处不同目录的同名源（penguin / dessert / cat-new / butterfly-ai …）。替换文件时
      无条件 rmtree 会连带删掉**另一个模型**的 lod-meta.json + 分块目录 ⇒ 它的流式渲染
      当场 404（产物不可再生，只能重转，分钟级 GPU 重计算）。
      同目录下的单文件共享另有 `_find_existing_model_file` 去重机制造成，两种情况都要判。
    """
    needle = f"converted/{dirname}/"
    try:
        rows = (await db.execute(
            select(Model3D.id, Model3D.model_url, Model3D.stream_url, Model3D.model_url_fallback)
            .where(Model3D.id != model_id)
        )).all()
        for _rid, *_urls in rows:
            for u in _urls:
                if u and needle in urllib.parse.unquote(str(u)):
                    return True
    except Exception as e:  # noqa: BLE001 —— 判不出来就不删（宁可留孤儿文件，不误删别人产物）
        logger.warning(f"[models] converted 目录引用检查失败（按被引用处理）: {e}")
        return True
    return False


@router.post("/{model_id}/file", response_model=ModelResponse)
async def replace_model_file(
    model_id: str,
    file: UploadFile = File(...),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    替换模型文件（管理员）
    上传新文件替换模型的现有文件
    Replace model file (admin only)
    """
    # 1. 查找模型
    result = await db.execute(
        select(Model3D).where(Model3D.id == model_id)
    )
    model = result.scalar_one_or_none()

    if not model:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Model not found"
        )

    # 2. 校验文件扩展名
    VALID_EXTENSIONS = {'.glb', '.gltf', '.ply', '.spz', '.obj', '.fbx', '.stl', '.splat', '.sog'}
    original_filename = file.filename or 'model.bin'
    ext = os.path.splitext(original_filename)[1].lower()

    if ext not in VALID_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"不支持的模型格式: {ext}，支持的格式: {', '.join(VALID_EXTENSIONS)}"
        )

    # 3. 确定保存路径
    current_dir = os.path.dirname(os.path.abspath(__file__))
    # ★ 2026-08-24 修复: current_dir=backend/app/api/v1, 上溯4层到项目根 web3D/
    #   （此前误写5层 → 文件写到 D:/HBuilderProjects/models/，与 /static-models 挂载目录不一致 → 404）
    project_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(current_dir))))
    models_dir = os.path.join(project_root, "models")
    os.makedirs(models_dir, exist_ok=True)

    # ★ 2026-10-16 修复「替换后 meta.json 还是旧的 / 404」：
    #   流式模型的 model_url 指向 converted/<stem>/xxx.json，其「子目录」是旧转换产物目录
    #   —— 新源文件绝不能存进去（随后的整目录清理会连新文件一起删）。落回 models/ 根。
    old_url = model.model_url or ''
    old_rel = urllib.parse.unquote(old_url[len('/static-models/'):]) if old_url.startswith('/static-models/') else ''
    old_subdir = os.path.dirname(old_rel)  # 例如 'ztx' / 'converted/<stem>' / ''
    if old_subdir.startswith('converted'):
        old_subdir = ''
    target_dir = os.path.join(models_dir, old_subdir) if old_subdir else models_dir
    os.makedirs(target_dir, exist_ok=True)

    # 4. 生成唯一文件名（保留模型ID前缀防止冲突）
    safe_filename = f"{model.id[:8]}_{original_filename}"

    # 5. 保存新文件
    try:
        content = await file.read()
        file_path = os.path.join(target_dir, safe_filename)
        with open(file_path, "wb") as f:
            f.write(content)
        logger.info(f"File replaced for model {model.id}: {file_path} ({len(content)} bytes)")
    except Exception as e:
        logger.error(f"Failed to save replacement file: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"文件保存失败: {str(e)}"
        )

    # 6. 清理旧产物（★ 2026-10-16 重写）
    #    旧文件在 converted/<stem>/ 下 ⇒ 它是流式转换产物目录的一员，只删单文件会留下
    #    孤儿 webp + 旧的单级 meta.json（用户实测「meta.json 还是原来的」+ meta.json 404），
    #    必须整目录移除；普通单文件照旧删除。同名重复替换时 old_path==file_path，跳过。
    if old_url.startswith('/static-models/'):
        old_rel = urllib.parse.unquote(old_url[len('/static-models/'):])
        old_path = os.path.join(models_dir, old_rel)
        old_parts = old_rel.replace("\\", "/").split('/')
        if len(old_parts) >= 2 and old_parts[0] == 'converted':
            old_conv_dir = os.path.join(models_dir, 'converted', old_parts[1])
            if os.path.isdir(old_conv_dir) and not os.path.samefile(old_conv_dir, target_dir):
                # ★ 2026-10-31：目录被其它模型行引用时不删（见 _converted_dir_used_by_others）
                if await _converted_dir_used_by_others(db, model_id, old_parts[1]):
                    logger.info(f"Old converted dir shared by other models, kept: {old_conv_dir}")
                else:
                    shutil.rmtree(old_conv_dir, ignore_errors=True)
                    logger.info(f"Old converted dir removed: {old_conv_dir}")
        elif os.path.exists(old_path) and os.path.abspath(old_path) != os.path.abspath(file_path):
            # ★ 上传去重（_find_existing_model_file）会让多个模型行共享同一磁盘文件
            #   —— 删除前确认无其他行引用（model_url / fallback），防弄坏别的模型。
            shared = await db.execute(
                select(Model3D.id).where(
                    Model3D.id != model.id,
                    or_(Model3D.model_url == old_url, Model3D.model_url_fallback == old_url),
                ).limit(1)
            )
            if shared.scalars().first():
                logger.info(f"Old file shared by other model rows, kept on disk: {old_path}")
            else:
                try:
                    os.remove(old_path)
                    logger.info(f"Old file removed: {old_path}")
                except Exception as e:
                    logger.warning(f"Failed to remove old file {old_path}: {e}")

    # 7. 更新模型记录（保持子目录，与磁盘位置一致）
    new_rel = os.path.relpath(file_path, models_dir).replace("\\", "/")
    model.model_url = f"/static-models/{urllib.parse.quote(new_rel)}"
    model.file_size = len(content)
    model.format = ext.lstrip('.')
    # ★ 旧流式引用全部作废：stream_url 仍指向已删除的旧 converted 目录，不清空则列表
    #   接口沿用 DB 旧值 → 前端按旧 meta.json 加载 → 404/旧内容。新 stream_url 由下方
    #   调度的转换任务完成后写入。（stream_format 暂无 DB 列，无需处理）
    model.stream_url = None
    model.model_url_fallback = None
    # ★ 2026-10-31 审查修复：`stream_format` **不是 DB 列**，而是从
    #   metadata_json.stream_format 派生的（schemas/model.py:231 的 model_validator）。
    #   上面只清了 stream_url，旧元数据里的 stream_format='lod-sog'（以及 auto_lod/auto_unpacked/
    #   auto_converted 这些"已转换"标记）还在 ⇒ 列表徽标继续显示 LOD、前端按 octree 通道
    #   去加载刚刚被删掉的 lod-meta.json（404 或旧内容）。与新产物一起作废，
    #   等下面 schedule_auto_convert 完成后重新写回。
    _meta = dict(model.metadata_json) if isinstance(model.metadata_json, dict) else {}
    for _stale_key in ("stream_format", "auto_lod", "auto_unpacked", "auto_converted"):
        _meta.pop(_stale_key, None)
    model.metadata_json = _meta

    await db.flush()
    await db.refresh(model)

    # 7.5 ★ 与上传同源：调度后台自动转换/解包/LOD（此前替换缺这一步 —— 新文件从不
    #     转换，meta.json/webp 产物从不生成，前端只能吃旧产物或 404，即本次用户报障根因）。
    #     同名重复替换时 converted/<新stem> 可能残留上一次的产物 —— 先删再调度，强制重建。
    new_stem = os.path.splitext(os.path.basename(file_path))[0]
    new_conv_dir = os.path.join(models_dir, 'converted', new_stem)
    if os.path.isdir(new_conv_dir) and not await _converted_dir_used_by_others(db, model_id, new_stem):
        shutil.rmtree(new_conv_dir, ignore_errors=True)
        logger.info(f"Stale converted dir of replaced file removed: {new_conv_dir}")
    from app.services.auto_convert import schedule_auto_convert
    # expect_url = 刚写入的新文件 URL：后台任务落库前校验，防并发替换竞态覆盖
    await schedule_auto_convert(str(model.id), file_path, auto_lod=True, expect_url=model.model_url)
    # ★ 2026-10-29 碰撞体候选探针（只分析打标记，不自动生成；异常全吞不影响替换）
    try:
        from app.services.collision_convert import schedule_collision_probe
        schedule_collision_probe(str(model.id), model.model_url or "")
    except Exception as _e:  # noqa: BLE001
        logger.debug(f"[collision] 替换后探针调度跳过: {_e}")

    logger.info(f"Model file replaced: {model.name} by {current_user.username}")

    await _log_action(
        db, current_user, "update", "model", model_id,
        model.name or model_id, status=model.status,
        detail=f"替换模型文件为 {safe_filename}，format={model.format}",
    )

    return ModelResponse.model_validate(model)


def _find_existing_model_file(
    models_dir: str, filename: str, size: int, content: bytes
) -> Optional[str]:
    """★ 2026-08-24 新增：模型文件去重（引用优先，复制兜底）。

    在 models/ 下（含 ztx/converted/opensplat 等所有子目录）递归查找
    同名 + 同大小 + 内容 SHA-256 一致的已存在文件：
      - 命中 → 返回其相对路径（posix 风格，如 "ztx/香港科技大学.sog"），调用方只登记引用不写盘
      - 未命中 → 返回 None，调用方正常落盘
    判定策略（兼顾速度与严谨）：
      1. 按文件名粗筛（os.walk 遍历，O(n) 文件名匹配，快）
      2. 同大小再细筛（跳过大小不同的文件，避免读大文件）
      3. 仅疑似命中才读盘算 SHA-256 与上传内容比对（最终确认，防"同名同大小但内容不同"巧合）
    """
    if not size or not content:
        return None
    import hashlib

    digest = hashlib.sha256(content).hexdigest()
    for dirpath, _dirs, filenames in os.walk(models_dir):
        if filename not in filenames:
            continue
        candidate = os.path.join(dirpath, filename)
        try:
            if os.path.getsize(candidate) != size:
                continue
            with open(candidate, "rb") as f:
                if hashlib.sha256(f.read()).hexdigest() == digest:
                    rel = os.path.relpath(candidate, models_dir).replace("\\", "/")
                    return rel
        except OSError:
            continue
    return None


@router.post("/upload", response_model=ModelResponse, status_code=status.HTTP_201_CREATED)
async def upload_model(
    request: Request,
    file: UploadFile = File(...),
    category: Optional[str] = Form(None),
    display_name: Optional[str] = Form(None),
    icon: Optional[str] = Form(None),
    color_hex: Optional[str] = Form(None),
    show_on_homepage: Optional[bool] = Form(None),
    homepage_added: Optional[bool] = Form(None),
    sort_order: Optional[int] = Form(None),
    auto_lod: bool = Form(True),  # ★ 单传=True 入库即自动建 LOD；批量=False 跳过（按钮触发，避免占通道）
    approve: bool = Form(True),  # ★ 2026-10-26：手机端传 False → 入库为 pending 待审核，admin 后台审核放行；网页端不传维持 approved
    metadata_json: Optional[str] = Form(None),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
    _: bool = Depends(require_model_quota),
):
    """
    上传模型文件（管理员）
    支持格式: glb, gltf, ply, spz, obj, fbx, stl, splat
    文件保存到 models/ 目录，并自动创建数据库记录（状态: approved）
    """
    # 租户ID
    tenant_id = current_user.tenant_id or getattr(request.state, "tenant_id", None)
    # 1. 校验文件扩展名
    VALID_EXTENSIONS = {'.glb', '.gltf', '.ply', '.spz', '.obj', '.fbx', '.stl', '.splat', '.sog'}
    original_filename = file.filename or 'model.bin'
    ext = os.path.splitext(original_filename)[1].lower()
    
    if ext not in VALID_EXTENSIONS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"不支持的模型格式: {ext}，支持的格式: {', '.join(VALID_EXTENSIONS)}"
        )
    
    # 2. 确定 models/ 目录路径
    # api/v1/models.py -> api/v1 -> api -> app -> backend -> web3D (项目根)
    # ★ 2026-08-24 修复: 此前误写 5 层 dirname → project_root=D:/HBuilderProjects
    #   → 文件落错盘 D:/HBuilderProjects/models/，而 /static-models 挂载的是 web3D/models/ → 404
    current_dir = os.path.dirname(os.path.abspath(__file__))
    project_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(current_dir))))
    models_dir = os.path.join(project_root, "models")
    os.makedirs(models_dir, exist_ok=True)

    # 3. 生成磁盘安全文件名（★ 2026-08-24 修复: uuid 短码替换中文原名）
    #    - 磁盘文件名与 model_url 完全一致（无中文/空格/重名后缀），彻底消除编码与路径不一致问题
    #    - 显示名仍取原始中文名（name_fallback 用 base_name），用户无感
    base_name = os.path.splitext(original_filename)[0]
    safe_filename = f"{uuid.uuid4().hex[:12]}{ext}"
    
    # 4. 读取并保存文件到磁盘
    try:
        content = await file.read()
    except Exception as e:
        logger.error(f"Failed to read uploaded file: {str(e)}")
        raise HTTPException(
            status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
            detail=f"文件读取失败: {str(e)}"
        )

    # ★ 4.0 去重检测（★ 2026-08-24 根治：引用优先，复制兜底）
    #   模型若已在 models/ 下（含 ztx 等子目录），只登记路径引用，绝不重复复制字节。
    #   判定：同名 + 同大小 → 内容 SHA-256 最终确认（防不同内容同名巧合）。
    existing_rel = _find_existing_model_file(models_dir, original_filename, len(content), content)
    if existing_rel:
        logger.info(
            f"Model already exists, reusing path (no copy): "
            f"{existing_rel} ({len(content)} bytes), skip write"
        )

    # 4.1 租户存储配额检查（DEBUG模式跳过）
    if tenant_id and not settings.DEBUG:
        from app.core.quota_guard import check_storage_quota
        if not await check_storage_quota(tenant_id, len(content), db):
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Storage quota exceeded. Please upgrade your plan."
            )

    if not existing_rel:
        try:
            file_path = os.path.join(models_dir, safe_filename)
            with open(file_path, "wb") as f:
                f.write(content)
            logger.info(f"File saved: {file_path} ({len(content)} bytes)")
        except Exception as e:
            logger.error(f"Failed to save uploaded file: {str(e)}")
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail=f"文件保存失败: {str(e)}"
            )
    
    # 5. 确定模型格式
    fmt = ext.lstrip('.')
    
    # 6. 确定分类（前端可选，默认 other）
    valid_categories = [
        'character', 'scene', 'prop', 'vehicle', 'box',
        'animation', 'nature', 'animal', 'architecture',
        'food', 'industry', 'art', 'other'
    ]
    cat = category if category and category in valid_categories else 'other'
    
    # 7. 生成显示名称（美化文件名）作为 fallback
    name_fallback = base_name.replace('-', ' ').replace('_', ' ').replace('.', ' ')
    name_fallback = ' '.join(w.capitalize() for w in name_fallback.split() if w)
    if not name_fallback:
        name_fallback = base_name
    
    # 8. 构建模型访问 URL
    # ★ 去重命中 → 指向已存在的相对路径（含子目录）；未命中 → uuid 短码新文件
    if existing_rel:
        model_url = f"/static-models/{urllib.parse.quote(existing_rel)}"
    else:
        model_url = f"/static-models/{urllib.parse.quote(safe_filename)}"
    
    # 9. 创建数据库记录
    new_model = Model3D(
        id=str(uuid.uuid4()),
        name=display_name or name_fallback,
        description=f"管理员上传: {original_filename}" + ("（引用已有文件，未复制）" if existing_rel else ""),
        category=cat,
        status="approved" if approve else "pending",
        model_url=model_url,
        format=fmt,
        file_size=len(content),
        created_by=current_user.id,
        tenant_id=tenant_id,  # 租户隔离
        reviewed_by=current_user.id,
        reviewed_at=datetime.utcnow(),
        tags=['upload'],
        display_name=display_name,
        icon=icon,
        color_hex=color_hex,
        show_on_homepage=show_on_homepage if show_on_homepage is not None else False,
        homepage_added=homepage_added if homepage_added is not None else (show_on_homepage if show_on_homepage is not None else False),
        sort_order=sort_order if sort_order is not None else 0,
        model_url_fallback=None,
    )

    if metadata_json:
        try:
            import json
            new_model.metadata_json = json.loads(metadata_json)
        except json.JSONDecodeError:
            logger.warning(f"Invalid metadata_json: {metadata_json}")
    
    db.add(new_model)
    await db.flush()
    await db.refresh(new_model)

    await _log_action(
        db, current_user, "upload", "model", str(new_model.id),
        new_model.name or name_fallback, status="approved",
        detail=f"上传模型文件 {safe_filename}，format={fmt}",
    )

    # ★ 入库自动压缩转换（P0-A）：≥20MB 的 .ply/.splat 后台转 SOG 并切 model_url，
    #   原始文件保留（fallback）；失败静默降级（渐进骨架已兜底体验），不阻塞上传响应。
    if existing_rel:
        _abs = os.path.join(models_dir, existing_rel)
    else:
        _abs = os.path.join(models_dir, safe_filename)
    from app.services.auto_convert import schedule_auto_convert
    # expect_url：新建行无并发替换，但统一口径传快照，行为一致便于排查
    await schedule_auto_convert(str(new_model.id), _abs, auto_lod=auto_lod, expect_url=model_url)
    # ★ 2026-10-29 碰撞体候选探针（上传即分析：列表直接显示「可生成 / 不适用」标记）
    try:
        from app.services.collision_convert import schedule_collision_probe
        schedule_collision_probe(str(new_model.id), model_url)
    except Exception as _e:  # noqa: BLE001
        logger.debug(f"[collision] 上传探针调度跳过: {_e}")

    return ModelResponse.model_validate(new_model)


@router.post("/import", summary="通过文件路径导入模型到模型库")
async def import_model_by_path(
    request: Request,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    """
    通过文件路径直接导入模型到模型库（用于模型格式转换后的导入）
    请求体: { name, format, file_path, file_size?, category?, metadata_json? }

    支持流式格式 (meta.json + webp): format="auto"/"streaming" 时自动识别，
    计算目录总大小，设置 stream_url 和元数据标记。

    ★ 关联原型文件：若模型库中已存在同名/同原文件记录，则更新原记录的 stream_url，
      而非创建重复条目，保证前端加载时优先走 json+webp 流式。
    """
    body = await request.json()
    name = body.get("name", "未命名模型")
    fmt = body.get("format", "ply")
    file_path_val = body.get("file_path", "")
    file_size = body.get("file_size", 0)
    category = body.get("category", "other")
    metadata_json = body.get("metadata_json", {}) or {}
    original_name = body.get("original_name") or name

    if not file_path_val:
        raise HTTPException(status_code=400, detail="file_path 不能为空")

    # 标准化路径：兼容相对路径、目录路径、URL 路径
    models_root = Path(__file__).resolve().parent.parent.parent.parent.parent / "models"
    raw_path = Path(file_path_val)

    # 先尝试按相对于 models 根目录解析
    if not raw_path.is_absolute():
        candidates = [models_root / file_path_val, Path.cwd() / file_path_val]
        for cand in candidates:
            if cand.exists():
                raw_path = cand
                break

    # 如果传入的是目录且是流式目录，自动定位到 meta.json
    if raw_path.is_dir():
        meta_candidate = raw_path / "meta.json"
        if meta_candidate.exists():
            raw_path = meta_candidate

    model_file = raw_path
    if not model_file.exists():
        raise HTTPException(status_code=404, detail=f"模型文件不存在: {file_path_val}")

    # ★ 检测流式格式: format 为 "auto"/"streaming" 或文件是 meta.json
    is_streaming = (
        fmt in ("auto", "streaming") or
        model_file.name.lower() == "meta.json" or
        model_file.suffix.lower() == '.json'
    )

    # 确定最终的 format 字段值 (数据库 ENUM 现在支持 'streaming')
    db_format = "streaming" if is_streaming else fmt

    # 将本地绝对路径转为 /static-models/ URL
    try:
        relative_path = model_file.resolve().relative_to(models_root.resolve())
        model_url = f"/static-models/{relative_path.as_posix()}"
    except ValueError:
        model_url = file_path_val

    # ★ 流式格式: 计算目录总大小, 设置 stream_url
    stream_url = None
    metadata_extra = {}
    if is_streaming:
        task_dir = model_file.parent  # meta.json 所在目录
        stream_url = model_url  # meta.json URL 就是 stream_url

        # 计算目录总大小（meta.json + 所有 webp 纹理）
        if not file_size:
            total_size = 0
            for f in task_dir.iterdir():
                if f.is_file() and f.suffix.lower() in ('.json', '.webp'):
                    total_size += f.stat().st_size
            file_size = total_size if total_size > 0 else model_file.stat().st_size

        # 收集纹理文件列表
        textures = sorted([
            f.name for f in task_dir.iterdir()
            if f.is_file() and f.suffix.lower() == '.webp'
        ])

        metadata_extra = {
            "streaming": True,
            "textures": textures,
            "texture_count": len(textures),
            "source": "local_conversion",
            "converted_from": original_name,
        }
        # ★ 分级 LOD 产物（lod-meta.json + 0_0/ 等分块目录）：
        #   打 stream_format 标记，showcase 前端据此强制走 GSplatOctreeParser 通道路由
        if model_file.name.lower() == "lod-meta.json":
            metadata_extra["stream_format"] = "lod-sog"

        logger.info(
            f"Importing streaming model: dir={task_dir}, "
            f"size={file_size}B, textures={len(textures)}, "
            f"stream_url={stream_url}"
        )

    if not file_size:
        file_size = model_file.stat().st_size

    # 合并元数据
    if isinstance(metadata_json, dict):
        metadata_json.update(metadata_extra)
    final_meta = metadata_json if metadata_json else metadata_extra

    # ★ 关联原型记录：按 name / original_name / model_url / stream_url 匹配已有模型
    existing_model = None
    search_terms = [name, original_name]
    for term in search_terms:
        if not term:
            continue
        # 去掉扩展名后匹配，兼容 "文物馆.sog" 与数据库里 "文物馆"
        base_term = Path(term).stem
        result = await db.execute(
            select(Model3D).where(
                or_(
                    Model3D.name == term,
                    Model3D.name == base_term,
                    Model3D.display_name == term,
                    Model3D.display_name == base_term,
                    Model3D.model_url.ilike(f"%{term}"),
                    Model3D.stream_url.ilike(f"%{term}") if stream_url else False,
                )
            )
        )
        existing_model = result.scalar_one_or_none()
        if existing_model:
            break

    # ★ 兜底：按最终 URL 精确去重，避免同名/同路径产生重复记录
    if not existing_model:
        url_check = await db.execute(
            select(Model3D).where(
                or_(
                    Model3D.model_url == model_url,
                    Model3D.stream_url == stream_url if stream_url else False,
                )
            )
        )
        existing_model = url_check.scalar_one_or_none()

    # ★ 原地升级（2026-10-10 设计修订）：匹配到原型一律原地升级，不再新建变体条目 ——
    #   最终形态只保留一个流式（优先 LOD）：单文件流式(meta.json)/PLY 原型 → LOD(lod-meta.json)
    #   直接替换 stream_url/model_url，避免「多流式并存」造成前端重复卡片与地址漂移。
    #   - 原始地址保护：仅当 URL 实际变化时才写 fallback（幂等防污染）；
    #   - 审核状态保持原型原状（不碰 status，符合 2026-08-16 转换产物过审铁律；
    #     approved 原型即时升级生效，pending 原型审核通过后生效）；
    #   - 无原型匹配 → 落到下方 new_model 新建（pending 待审核）。
    _STREAM_FMT_LABEL = {"lod-sog": "LOD", "sog-bundle": "SOG"}

    if is_streaming and existing_model:
        new_fmt = final_meta.get("stream_format") if isinstance(final_meta, dict) else None
        # ★ 幂等防污染：重复导入同一条流式 URL 时不得把流式 URL 存成 fallback
        if existing_model.model_url != model_url:
            existing_model.model_url_fallback = existing_model.model_url
            existing_model.model_url = model_url
        existing_model.stream_url = stream_url
        existing_model.format = "streaming"
        # ★ 同步写 stream_format 列（不只是 metadata_json）：与建造过程路径保持一致，
        #   保证前端 getModelBadge 按列显示 LOD/SOG 标签、frontend-route 按列路由 octree。
        if new_fmt:
            existing_model.stream_format = new_fmt
        existing_model.file_size = file_size
        if final_meta:
            existing_meta = existing_model.metadata_json or {}
            if isinstance(existing_meta, dict):
                existing_meta.update(final_meta)
                existing_model.metadata_json = existing_meta
            else:
                existing_model.metadata_json = final_meta
        await db.commit()
        await db.refresh(existing_model)
        logger.info(
            f"Model upserted from conversion: {existing_model.name} "
            f"({db_format}, {new_fmt}, {file_size} bytes) by {current_user.username}, "
            f"stream_url={stream_url}"
        )
        await _log_action(
            db, current_user, "update", "model", existing_model.id,
            existing_model.name or name, status=existing_model.status,
            detail=f"原地升级为流式({new_fmt})，stream_url={stream_url}",
        )
        return {
            "success": True,
            "id": existing_model.id,
            "name": existing_model.name,
            "format": db_format,
            "model_url": model_url,
            "model_url_fallback": existing_model.model_url_fallback,
            "stream_url": stream_url,
            "file_size": file_size,
            "status": existing_model.status,
            "is_streaming": True,
            "metadata": final_meta,
            "message": f"模型 {existing_model.name} 已原地升级为 {_STREAM_FMT_LABEL.get(new_fmt or 'sog-bundle', '流式')} 流式",
            "upserted": True,
        }

    # ★ 2026-08-16 修复：本地转换生成的流式模型 NOT 自动 approved。
    # 只有「从模型库已有记录更新格式」或「管理员显式导入已审核资源」才直接 approved；
    # 本地目录上传后转换出的新流式资源必须进入待审核，防止官网直接显示未审模型。
    auto_status = "pending"

    new_model = Model3D(
        id=str(uuid.uuid4()),
        name=name,
        description=f"从格式转换导入: 流式格式 (本地生成)" if is_streaming else f"从格式转换导入: {fmt}",
        category=category if category != "other" else "other",
        status=auto_status,
        model_url=model_url,
        format=db_format,
        file_size=file_size,
        stream_url=stream_url,
        metadata_json=final_meta if final_meta else None,
        created_by=current_user.id,
        data_source="conversion",
    )

    db.add(new_model)
    await db.commit()
    await db.refresh(new_model)

    await _log_action(
        db, current_user, "upload", "model", new_model.id,
        new_model.name or name, status=auto_status,
        detail=f"从格式转换导入 {db_format}，大小 {file_size}B",
    )

    # ★ 入库自动压缩转换（P0-A）：训练/转换产出的 .ply/.splat 大文件后台转 SOG
    if not is_streaming:
        from app.services.auto_convert import model_url_to_abs, schedule_auto_convert
        _abs = model_url_to_abs(model_url)
        if _abs and os.path.exists(_abs):
            await schedule_auto_convert(str(new_model.id), _abs)
            # ★ 2026-10-29 碰撞体候选探针（导入即分析，列表打标记）
            try:
                from app.services.collision_convert import schedule_collision_probe
                schedule_collision_probe(str(new_model.id), model_url)
            except Exception as _ce:  # noqa: BLE001
                logger.debug(f"[collision] 导入探针调度跳过: {_ce}")

    status_msg = "已自动通过审核" if is_streaming else "等待审核"
    logger.info(
        f"Model imported from conversion: {name} ({db_format}, {file_size} bytes) "
        f"by {current_user.username}, streaming={is_streaming}, status={auto_status}"
    )

    return {
        "success": True,
        "id": new_model.id,
        "name": new_model.name,
        "format": db_format,
        "model_url": model_url,
        "stream_url": stream_url,
        "file_size": file_size,
        "status": auto_status,
        "is_streaming": is_streaming,
        "metadata": final_meta,
        "message": f"模型 {name} 已导入模型库，{status_msg}",
    }


# ======================== 社交互动 ========================


def _get_visitor_id(request: Request) -> str:
    """
    根据请求生成访客标识（用于点赞去重）
    基于 IP + UserAgent 哈希，无需登录
    """
    ip = request.client.host if request.client else "unknown"
    ua = request.headers.get("user-agent", "unknown")
    raw = f"{ip}:{ua}"
    return hashlib.sha256(raw.encode()).hexdigest()[:16]


@router.post("/{model_id}/like")
async def toggle_model_like(
    model_id: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """
    切换点赞状态（无需登录）
    如果已点赞则取消点赞，未点赞则添加点赞
    Toggle like status on a model (no auth required)
    """
    # 1. 查找模型
    result = await db.execute(
        select(Model3D).where(Model3D.id == model_id)
    )
    model = result.scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=404, detail="Model not found")

    visitor_id = _get_visitor_id(request)

    # 2. 检查是否已点赞
    like_result = await db.execute(
        select(ModelLike).where(
            ModelLike.model_id == model_id,
            ModelLike.visitor_id == visitor_id,
        )
    )
    existing_like = like_result.scalar_one_or_none()

    if existing_like:
        # 已点赞 → 取消点赞
        await db.delete(existing_like)
        model.likes_count = max(0, (model.likes_count or 0) - 1)
        await db.flush()
        return {"liked": False, "likes_count": model.likes_count}
    else:
        # 未点赞 → 添加点赞
        new_like = ModelLike(
            id=str(uuid.uuid4()),
            model_id=model_id,
            visitor_id=visitor_id,
        )
        db.add(new_like)
        model.likes_count = (model.likes_count or 0) + 1
        await db.flush()
        return {"liked": True, "likes_count": model.likes_count}


@router.post("/{model_id}/view")
async def increment_model_view(
    model_id: str,
    db: AsyncSession = Depends(get_db),
):
    """
    增加模型观看数（无需登录）
    每次打开查看器时调用
    Increment view count on a model (no auth required)
    """
    result = await db.execute(
        select(Model3D).where(Model3D.id == model_id)
    )
    model = result.scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=404, detail="Model not found")

    model.views_count = (model.views_count or 0) + 1
    await db.flush()

    return {"views_count": model.views_count, "likes_count": model.likes_count}


# 未登录海报上传的体积上限（Content-Length 早拒 + 解码后硬上限同一口径）
THUMB_MAX_BODY_BYTES = 24 * 1024 * 1024
THUMB_MAX_IMAGE_BYTES = 16 * 1024 * 1024


def _normalize_thumb_bytes(img_data: bytes, max_edge: int = 1024) -> bytes:
    """把上传的海报规范化成**真正的 JPEG**（扩展名 .jpg 与内容永远一致）。

    ★ 2026-11-05（#66 根因）：旧实现无视 dataURL 的 MIME，一律写 `{id}_thumb.jpg`。
    老客户端发的是 `data:image/png` ⇒ 实测 271 张封面里 **234 张是「PNG 字节 + .jpg 扩展名」**，
    合计 162.4MB（占封面总体积 98%）；而真 JPEG 那 38 张只有 2.4MB（中位 50KB）。
    浏览器能嗅探显示，但：① Content-Type 与内容不符；② 体积约是 JPEG 的 9 倍。
    规则：已是 JPEG 原样返回（不二次压缩）；否则 RGB 化（去 alpha）+ 最长边 ≤max_edge + JPEG q85。
    """
    if img_data[:2] == b"\xff\xd8":
        return img_data
    from PIL import Image
    import io as _io
    im = Image.open(_io.BytesIO(img_data))
    if im.mode != "RGB":
        im = im.convert("RGB")      # RGBA/LA/P → RGB（海报是满屏渲染，alpha 恒 255）
    im.thumbnail((max_edge, max_edge), Image.LANCZOS)   # 只缩不放
    buf = _io.BytesIO()
    im.save(buf, "JPEG", quality=85, optimize=True, subsampling=2)
    return buf.getvalue()


@router.post("/{model_id}/thumbnail")
async def upload_model_thumbnail(
    model_id: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """
    上传模型缩略图（无需登录，由前端 viewer 自动截取）
    接受 base64 图片数据，保存到 /static/covers/ 目录
    Upload model thumbnail from viewer capture
    """
    # 1. 查找模型
    result = await db.execute(
        select(Model3D).where(Model3D.id == model_id)
    )
    model = result.scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=404, detail="Model not found")

    try:
        # ★ 2026-11-06：本接口**无需登录**（viewer 自动截帧上传），原来对 body 大小没有任何上限
        #   ⇒ 任何人可对任意模型 POST 几百 MB，后端 json()+b64decode+PIL 全吃进内存。
        #   先用 Content-Length 早拒（在读 body 之前），再对解码后的字节设硬上限。
        #   上限取 24MB：实测 1024 宽的 viewer 截图（PNG/JPEG base64）只有 1~4MB ⇒ 正常链路不受影响。
        try:
            _cl = int(request.headers.get("content-length") or 0)
        except (TypeError, ValueError):
            _cl = 0
        if _cl > THUMB_MAX_BODY_BYTES:
            raise HTTPException(status_code=413,
                                detail=f"海报数据过大（{_cl} > {THUMB_MAX_BODY_BYTES} 字节）")
        body = await request.json()
        if not isinstance(body, dict):
            raise HTTPException(status_code=400, detail="Invalid image data")
        data_url = body.get("data_url", "")
        camera_params = body.get("camera_params", None)

        if not data_url or not data_url.startswith("data:image/"):
            raise HTTPException(status_code=400, detail="Invalid image data")

        # 2. 解码 base64
        header, encoded = data_url.split(",", 1)
        img_data = base64.b64decode(encoded)
        # ★ Content-Length 可被省略（chunked 传输），解码后再卡一次硬上限
        if len(img_data) > THUMB_MAX_IMAGE_BYTES:
            raise HTTPException(status_code=413,
                                detail=f"海报数据过大（{len(img_data)} > {THUMB_MAX_IMAGE_BYTES} 字节）")
        # ★ 2026-11-05（#66）：规范化成真正的 JPEG —— 扩展名 .jpg 必须与内容一致
        _raw_len = len(img_data)
        img_data = _normalize_thumb_bytes(img_data)
        if len(img_data) != _raw_len:
            logger.info(f"Thumbnail normalized: {_raw_len} -> {len(img_data)} bytes "
                        f"({(len(img_data) / max(1, _raw_len)) * 100:.0f}%)")

        # 3. 确定保存路径
        current_dir = os.path.dirname(os.path.abspath(__file__))
        project_root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(current_dir))))
        covers_dir = os.path.join(project_root, "backend", "static", "covers")
        os.makedirs(covers_dir, exist_ok=True)

        # 4. 生成文件名并保存
        filename = f"{model_id[:8]}_thumb.jpg"
        filepath = os.path.join(covers_dir, filename)
        with open(filepath, "wb") as f:
            f.write(img_data)

        # 5. 更新模型的 thumbnail_url 和 camera_params
        # ★ 唯一 token 强制刷新：加时间戳+随机字符绕过浏览器缓存
        thumbnail_url = f"/app/covers/{filename}?t={int(time.time() * 1000)}_{secrets.token_hex(4)}"
        model.thumbnail_url = thumbnail_url

        # ★ 防御性归一化：camera_params 字段是 String 字符串列
        #    前端可能发 dict（已修复，但为了健壮性这里再做一次兼容）
        if camera_params is not None:
            import json as _json
            if isinstance(camera_params, (dict, list)):
                camera_params = _json.dumps(camera_params, ensure_ascii=False)
            elif not isinstance(camera_params, str):
                camera_params = str(camera_params)
            # 长度安全校验：避免脏数据撑爆列（限制 8KB）
            if len(camera_params) > 8192:
                camera_params = camera_params[:8192]
            model.camera_params = camera_params

        await db.flush()

        logger.info(
            f"Thumbnail saved for model {model.name}: {thumbnail_url} "
            f"({len(img_data)} bytes, camera_params={'yes' if camera_params else 'no'})"
        )

        return {"thumbnail_url": thumbnail_url, "success": True}

    except HTTPException:
        raise
    except Exception as e:
        logger.error(f"Failed to save thumbnail for model {model_id}: {e}")
        raise HTTPException(status_code=500, detail=str(e))


@router.post("/{model_id}/camera")
async def update_model_camera(
    model_id: str,
    request: Request,
    db: AsyncSession = Depends(get_db),
):
    """
    更新模型镜头参数（无需登录，由前端 viewer 自动截取 / 首帧 auto-fit 落库）
    仅更新 camera_params 字段（JSON 字符串），与 thumbnail 端点一致免鉴权。
    Update model camera parameters (saved viewpoint for restore / dynamic camera)
    """
    result = await db.execute(
        select(Model3D).where(Model3D.id == model_id)
    )
    model = result.scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=404, detail="Model not found")

    try:
        body = await request.json()
    except Exception:
        raise HTTPException(status_code=400, detail="Invalid JSON body")

    camera_params = body.get("camera_params", None)
    if camera_params is None:
        raise HTTPException(status_code=400, detail="camera_params required")

    model.camera_params = camera_params
    await db.flush()
    await db.refresh(model)

    logger.info(f"Camera params saved for model {model_id}")
    return {"id": model.id, "camera_params": model.camera_params}


@router.post("/{model_id}/convert-lod")
async def convert_to_lod(
    model_id: str,
    db: AsyncSession = Depends(get_db),
):
    """将模型转换为 PlayCanvas Streamed SOG LOD 格式（后台异步）"""
    result = await db.execute(select(Model).where(Model.id == model_id))
    model = result.scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=404, detail="Model not found")
    model_dir = Path(project_root) / "static-models" / "supersplat" / model.id
    if not (model_dir / "output.ply").exists():
        raise HTTPException(status_code=400, detail="Source PLY not found")
    if (model_dir / "lod-meta.json").exists():
        return {"status": "exists", "message": "LOD already generated"}

    async def _bg():
        # ★ 2026-10-10 修复：原调用已删除的自研脚本 scripts/build-one-lod.mjs（断链 404）。
        #   改用与「建造过程(from-library)」完全一致的官方实现 _build_lod_official
        #   （100% splat-transform 官方两步法：抽稀粗档 + tag-lod 组装），产物与引擎
        #   GSplatOctreeParser 兼容。源 PLY 优先取 output.ply，否则目录内首个 .ply。
        from app.api.v1.model_convert import (
            _build_lod_official,
            _load_lod_convert_config,
        )
        src = model_dir / "output.ply"
        if not src.exists():
            plies = sorted(model_dir.glob("*.ply"))
            if not plies:
                logger.error(f"[{model.id}] 源 PLY 不存在，无法建造 LOD: {model_dir}")
                return
            src = plies[0]
        task_id = str(uuid.uuid4())
        try:
            cfg = await _load_lod_convert_config()
            await _build_lod_official(
                task_id, src, model_dir, cfg, int(cfg.get("timeout_sec") or 1800))
            logger.info(f"[{model.id}] LOD 建造完成 → {model_dir / 'lod-meta.json'}")
        except Exception as e:  # noqa: BLE001 建造失败仅记录，不中断请求
            logger.error(f"[{model.id}] LOD 建造失败: {e}")

    asyncio.create_task(_bg())
    return {"status": "started", "message": f"LOD conversion started for {model.name}"}


@router.get("/{model_id}/download")
async def download_model_file(
    model_id: str,
    db: AsyncSession = Depends(get_db),
):
    """
    下载模型原始文件（受 allow_download 开关控制）
    关闭 allow_download 时返回 403，实现「后台控制是否允许抓取/下载官网模型」。
    不要求登录：官网访客也受该开关约束（关闭则任何人无法下载）。
    """
    # 读取模型防护开关
    protection = await _load_model_protection(db)
    if not protection.get("allow_download", True):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="模型下载已关闭（后台设置 allow_download=false）",
        )
    result = await db.execute(select(Model3D).where(Model3D.id == model_id))
    model = result.scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Model not found")
    target = model.model_url or getattr(model, "model_url_fallback", None) or model.stream_url
    if not target:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="模型文件不存在")
    # ★ 2026-11-06：只做站内重定向。这三个字段可被 PUT /models/{id} 改写，
    #   若允许 `https://evil/…` 或 `//evil/…`，本接口就变成开放重定向（下载链接挂在我们域名上）。
    #   实测库内 303 个模型的 model_url / stream_url / model_url_fallback 共 668 个值
    #   **全部**是 /static-models/ 站内路径 ⇒ 收紧零回归。
    _t = str(target)
    if not _t.startswith("/") or _t.startswith("//"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST,
                            detail="模型下载地址非法（仅允许站内绝对路径）")
    # 重定向到实际文件（由 nginx / 静态服务返回），避免后端代理大文件
    return RedirectResponse(url=_t, status_code=302)


@router.get("/{model_id}/lod-zip")
async def download_model_lod_zip(
    model_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    LOD 离线包下载（后台「ZIP」按钮 → 手机端「导入 LOD 包」离线渲染用）。
    把该模型的分级流式目录（lod-meta.json + 全部瓦片）打成 zip 流式返回。

    打包铁律（与 scripts/pack_lod_zip.py / 手机端 lod-import.js + convert-sw.js 约定一致）：
      1) ZIP_STORED 不压缩——webp/json 已是压缩格式，store 无体积损失；手机端读取走
         Blob.slice 纯切片（零解压依赖，旧内核 WebView 兼容），deflate 打包会在旧内核 503。
      2) zip 根目录即 lod-meta.json + 瓦片子目录（不做外层嵌套）。
      3) lod-meta 引用的瓦片缺失直接 400（缺瓦片=手机端打开黑屏，必须早失败）。
    """
    result = await db.execute(select(Model3D).where(Model3D.id == model_id))
    model = result.scalar_one_or_none()
    if not model:
        raise HTTPException(status_code=404, detail="模型不存在")

    # ── 定位 lod-meta.json：优先 stream_url，兜底 model_url（同列表端点 /static-models/ 映射口径）──
    lod_file: Path | None = None
    for u in (model.stream_url, model.model_url):
        if not u or not u.startswith("/static-models/"):
            continue
        rel = urllib.parse.unquote(u[len("/static-models/"):])
        # ★ 越界防护：stream_url/model_url 可被 PUT 改写，必须是 models 根内的路径，
        #   否则 ../../ 可让本接口把任意目录（含 lod-meta.json 的）打包下发。
        _root = get_models_root().resolve()
        f = (_root / rel).resolve()
        if not f.is_relative_to(_root):
            continue
        if f.is_file():
            lod_file = f if f.name == "lod-meta.json" else (f.parent / "lod-meta.json")
            if lod_file.exists():
                break
            lod_file = None
    if not lod_file:
        raise HTTPException(status_code=404, detail="该模型没有 LOD 分级流式产物（缺 lod-meta.json），无法打包离线包")
    model_dir = lod_file.parent

    # ── 引用完整性校验（缺瓦片=手机端黑屏，早失败）──
    try:
        meta = json.loads(lod_file.read_text(encoding="utf-8"))
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"lod-meta.json 解析失败: {e}")

    disk_names: set[str] = set()
    for root, _dirs, files in os.walk(model_dir):
        for n in files:
            disk_names.add(Path(root, n).relative_to(model_dir).as_posix())
    referenced: set[str] = set()

    def _walk(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k in ("file", "filename", "path") and isinstance(v, str):
                    referenced.add(v.replace("\\", "/"))
                _walk(v)
        elif isinstance(o, list):
            for v in o:
                _walk(v)

    _walk(meta)
    missing = sorted(x for x in referenced if x not in disk_names and not x.startswith("http"))
    if missing:
        raise HTTPException(status_code=400, detail=f"LOD 产物不完整，缺 {len(missing)} 个瓦片（前3: {', '.join(missing[:3])}），请重新转换后再打包")

    # ── store 打包（SpooledTemporaryFile：≤64MB 留内存，超出自动落盘，不占常驻内存）──
    # ★ 2026-10-25 只打 LOD 产物（lod-meta.json + 瓦片），目录里混放的 model.sog /
    #   output.ply / meta.json（单级流式）/ status.json 一律不入包——用户定稿「只要 LOD
    #   文件格式，避免 SOG 把包撑爆」（同目录混放是两步法转换的常态）。
    #   防呆：写完后复核 lod-meta 引用 ⊆ 包内，防排除规则误伤（如将来瓦片出现 .sog 形态）。
    skip_suffixes = (".sog", ".ply")
    skip_names = {"status.json", "input.ply", "output.ply", "meta.json"}
    packed: set[str] = {"lod-meta.json"}
    spool = tempfile.SpooledTemporaryFile(max_size=64 * 1024 * 1024)
    with zipfile.ZipFile(spool, "w", compression=zipfile.ZIP_STORED, allowZip64=True) as z:
        z.write(lod_file, "lod-meta.json")
        for root, _dirs, files in os.walk(model_dir):
            for n in files:
                full = Path(root) / n
                rel_name = full.relative_to(model_dir).as_posix()
                if rel_name == "lod-meta.json":
                    continue
                if rel_name in skip_names or rel_name.endswith(skip_suffixes):
                    continue
                z.write(full, rel_name)
                packed.add(rel_name)
    lost = sorted(x for x in referenced if x not in packed and not x.startswith("http"))
    if lost:
        spool.close()
        raise HTTPException(status_code=400, detail=f"打包校验失败：引用文件被排除规则误伤 {len(lost)} 个（前3: {', '.join(lost[:3])}），请反馈排查")
    size = spool.tell()
    spool.seek(0)

    safe_name = "".join(c for c in (model.name or "lod") if c not in '\\/:*?"<>|').strip() or "lod"
    quoted = urllib.parse.quote(f"{safe_name}-lod.zip")
    return StreamingResponse(
        spool,
        media_type="application/zip",
        headers={
            "Content-Disposition": f"attachment; filename*=UTF-8''{quoted}",
            "Content-Length": str(size),
        },
    )

