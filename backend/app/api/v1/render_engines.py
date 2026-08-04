"""
Web3D Backend - 渲染引擎插件化与版本控制 API
Render Engine Plugin & Version Control API endpoints.

依据：docs/03-技术文档/OK渲染引擎插件化与后台版本控制-可行性技术方案-v1.1.md
  - GET  /api/v1/render-engines        列表（可按 status 过滤）
  - POST /api/v1/render-engines        注册新引擎版本
  - GET  /api/v1/render-strategy       策略列表
  - POST /api/v1/render-strategy       新增/更新策略
阶段 1 仅提供读取 + 注册能力；晋升/回滚 UI 在阶段 5/6 接入。
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Any, Dict, List, Optional
import uuid

from app.database import get_db
from app.models.render_engine import (
    RenderEngine, RenderStrategy, RenderConfigSnapshot, INITIAL_ENGINES,
)
from loguru import logger

router = APIRouter()


# ---------- 阶段 6：配置快照 ----------
async def capture_snapshot(db: AsyncSession, reason: str) -> None:
    """
    写入一条 render_config_snapshots，记录当前 render_engines + render_strategy 全量状态。
    在「晋升 / 绑版本 / 策略变更 / 下线」等写操作后调用，支持一键回滚（§3.6-4）。
    """
    eng_rows = (await db.execute(select(RenderEngine))).scalars().all()
    strat_rows = (await db.execute(select(RenderStrategy))).scalars().all()
    snapshot = {
        "engines": [r.to_dict() for r in eng_rows],
        "strategies": [r.to_dict() for r in strat_rows],
    }
    db.add(RenderConfigSnapshot(snapshot=snapshot, reason=reason))
    # 与后续写操作同事务提交，故此处不单独 commit
    logger.info(f"📸 配置快照已记录：{reason}（engines={len(eng_rows)}, strategies={len(strat_rows)}）")

# 合法枚举值（与前端 resolveViewer / EngineManager 的 KNOWN_ENGINES 对齐）
VALID_STATUS = {"stable", "beta", "disabled", "archived"}
VALID_ENGINE_KIND = {"iframe", "spark", "threepipe", "aholo", "mkkellogg", "playcanvas"}
VALID_GPU_TIER = {"low", "mid", "high"}


# ---------- Pydantic 模型 ----------
class RenderEngineCreate(BaseModel):
    engine_key: str = Field(..., min_length=1, max_length=32)
    version: str = Field(..., min_length=1, max_length=32)
    engine_kind: str = Field(..., max_length=16)   # iframe/spark/threepipe
    viewer_path: Optional[str] = Field(None, max_length=255)
    entry_params: Optional[Dict[str, Any]] = None
    supported_formats: Optional[List[str]] = None
    gpu_tier: Optional[str] = None
    max_file_size: Optional[int] = Field(None, ge=0)
    status: str = "beta"                            # stable/beta/disabled/archived
    priority: int = Field(0, ge=0)
    checksum: Optional[str] = Field(None, max_length=64)

    @field_validator("status")
    @classmethod
    def _check_status(cls, v: str) -> str:
        if v not in VALID_STATUS:
            raise ValueError(f"status 必须是 {sorted(VALID_STATUS)} 之一，收到: {v}")
        return v

    @field_validator("engine_kind")
    @classmethod
    def _check_kind(cls, v: str) -> str:
        if v not in VALID_ENGINE_KIND:
            raise ValueError(f"engine_kind 必须是 {sorted(VALID_ENGINE_KIND)} 之一，收到: {v}")
        return v

    @field_validator("gpu_tier")
    @classmethod
    def _check_tier(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and v not in VALID_GPU_TIER:
            raise ValueError(f"gpu_tier 必须是 {sorted(VALID_GPU_TIER)} 之一，收到: {v}")
        return v

    @field_validator("viewer_path")
    @classmethod
    def _check_viewer_path(cls, v: Optional[str]) -> Optional[str]:
        # 前端 toAbsoluteViewerPath 会拼接 engineBase，故此处要求相对路径或完整 http(s) 地址
        if v and not (v.startswith("/") or v.startswith("http://") or v.startswith("https://")):
            raise ValueError("viewer_path 必须以 / 开头（相对路径）或为完整 http(s) 地址")
        return v


class EngineChainItem(BaseModel):
    engine_key: str = Field(..., min_length=1, max_length=32)
    version: Optional[str] = Field(None, max_length=32)


class RenderStrategyCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)
    engine_chain: List[EngineChainItem]
    rollout: int = Field(100, ge=0, le=100)


# ---------- 初始 seed ----------
async def ensure_seed_engines(db: AsyncSession) -> None:
    """
    首次访问时若 render_engines 为空，写入 §3.13.2 初始 6 引擎（v1.0.0 全 stable）。

    ★ 幂等 + 并发安全：首屏多张卡片会并发打到 GET /render-engines，
      两个请求可能同时读到空表并各自插入，触发 uq_render_engines_key_version 唯一约束。
      这里捕获 IntegrityError 并回滚视为"已被其他请求 seed 完成"，不向上抛错。
    """
    result = await db.execute(select(RenderEngine).limit(1))
    if result.scalars().first() is not None:
        return
    for item in INITIAL_ENGINES:
        db.add(RenderEngine(
            engine_key=item["engine_key"],
            version=item["version"],
            engine_kind=item["engine_kind"],
            viewer_path=item["viewer_path"],
            status="stable",
            priority=100,
        ))
    try:
        await db.commit()
        logger.info(f"✅ Seeded {len(INITIAL_ENGINES)} initial render engines (v1.0.0 stable)")
    except IntegrityError:
        await db.rollback()
        logger.debug("render_engines 已由并发请求完成 seed，跳过")


# ---------- 路由 ----------
@router.get("/render-engines")
async def list_render_engines(
    status: Optional[str] = Query(None, description="按 status 过滤: stable/beta/disabled/archived"),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    await ensure_seed_engines(db)
    if status and status not in VALID_STATUS:
        raise HTTPException(status_code=400, detail=f"status 必须是 {sorted(VALID_STATUS)} 之一")
    stmt = select(RenderEngine)
    if status:
        stmt = stmt.where(RenderEngine.status == status)
    # ★ 前端 pickStable 依赖"同 engine_key 内 priority 降序取首个"，
    #   priority 相同时用 created_at 降序保证新版本优先，避免顺序不确定
    stmt = stmt.order_by(
        RenderEngine.engine_key,
        RenderEngine.priority.desc(),
        RenderEngine.created_at.desc(),
    )
    result = await db.execute(stmt)
    rows = result.scalars().all()
    return {"success": True, "total": len(rows), "data": [r.to_dict() for r in rows]}


class RenderEngineUpdate(BaseModel):
    """阶段 5-①：引擎版本状态机/晋升/回滚的更新载荷（仅允许改运维相关字段）"""
    status: Optional[str] = Field(None)                  # stable/beta/disabled/archived
    priority: Optional[int] = Field(None, ge=0)
    viewer_path: Optional[str] = Field(None, max_length=255)
    entry_params: Optional[Dict[str, Any]] = None
    gpu_tier: Optional[str] = None
    max_file_size: Optional[int] = Field(None, ge=0)
    checksum: Optional[str] = Field(None, max_length=64)

    @field_validator("status")
    @classmethod
    def _check_status(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and v not in VALID_STATUS:
            raise ValueError(f"status 必须是 {sorted(VALID_STATUS)} 之一，收到: {v}")
        return v

    @field_validator("gpu_tier")
    @classmethod
    def _check_tier(cls, v: Optional[str]) -> Optional[str]:
        if v is not None and v not in VALID_GPU_TIER:
            raise ValueError(f"gpu_tier 必须是 {sorted(VALID_GPU_TIER)} 之一，收到: {v}")
        return v

    @field_validator("viewer_path")
    @classmethod
    def _check_viewer_path(cls, v: Optional[str]) -> Optional[str]:
        if v and not (v.startswith("/") or v.startswith("http://") or v.startswith("https://")):
            raise ValueError("viewer_path 必须以 / 开头（相对路径）或为完整 http(s) 地址")
        return v


@router.put("/render-engines/{engine_id}")
async def update_render_engine(
    engine_id: str,
    payload: RenderEngineUpdate,
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """阶段 5-①：更新引擎版本（状态机晋升/回滚、优先级、路径等）。"""
    result = await db.execute(select(RenderEngine).where(RenderEngine.id == engine_id))
    row = result.scalars().first()
    if not row:
        raise HTTPException(status_code=404, detail=f"引擎版本不存在: {engine_id}")

    updates = payload.model_dump(exclude_unset=True)
    if not updates:
        return {"success": True, "data": row.to_dict()}

    # 引擎 kind 一旦注册不允许改（影响 resolveViewer 的 kind 分支选择），防御性拒绝
    if "engine_kind" in updates:
        raise HTTPException(status_code=400, detail="engine_kind 为只读字段，注册后不可修改")

    for field, value in updates.items():
        setattr(row, field, value)
    # 阶段 6：写操作前先记录快照（同事务，确保可回滚）
    await capture_snapshot(db, f"更新引擎版本 {row.engine_key}@{row.version}")
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise HTTPException(status_code=400, detail=f"更新失败: {e.orig}")
    await db.refresh(row)
    logger.info(f"✅ 更新渲染引擎版本: {row.engine_key}@{row.version} → status={row.status}, priority={row.priority}")
    return {"success": True, "data": row.to_dict()}


@router.delete("/render-engines/{engine_id}")
async def delete_render_engine(
    engine_id: str,
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """阶段 5-①：下线引擎版本（物理删除；方案 §3.7.2 的"低峰窗口"由调用方保证）。"""
    result = await db.execute(select(RenderEngine).where(RenderEngine.id == engine_id))
    row = result.scalars().first()
    if not row:
        raise HTTPException(status_code=404, detail=f"引擎版本不存在: {engine_id}")

    # 防御：禁止删除某 engine_kind 下的「最后一个 stable」版本，否则 resolveViewer 在该技术栈下
    # 将无稳定版可解析，被迫回退到硬编码 FALLBACK_VIEWER_RELATIVE，线上渲染静默降级（§3.8.2）。
    # 运维需先晋升其他版本为 stable 或将该版本降级为 beta 后，方可删除。
    if row.status == 'stable':
        others = await db.execute(
            select(RenderEngine).where(
                RenderEngine.engine_kind == row.engine_kind,
                RenderEngine.status == 'stable',
                RenderEngine.id != row.id,
            )
        )
        if not others.scalars().first():
            raise HTTPException(
                status_code=409,
                detail=f"拒绝删除：{row.engine_kind} 技术栈下仅剩此 stable 版本，"
                       f"请先晋升其他版本或将其降级为 beta 后再删除（避免全站静默降级）",
            )

    label = f"{row.engine_key}@{row.version}"
    # 阶段 6：下线前记录快照，便于回滚恢复
    await capture_snapshot(db, f"下线引擎版本 {label}")
    await db.delete(row)
    await db.commit()
    logger.info(f"🗑 下线渲染引擎版本: {label}")
    return {"success": True, "deleted": label}


@router.post("/render-engines")
async def create_render_engine(
    payload: RenderEngineCreate,
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    # 唯一约束 (engine_key, version) 由 DB 保证；此处先查重给友好提示
    existing = await db.execute(
        select(RenderEngine).where(
            RenderEngine.engine_key == payload.engine_key,
            RenderEngine.version == payload.version,
        )
    )
    if existing.scalars().first():
        raise HTTPException(status_code=409, detail=f"引擎已存在: {payload.engine_key}@{payload.version}")

    # iframe 类引擎必须有 viewer_path，否则前端解析后拿不到可加载地址
    if payload.engine_kind == "iframe" and not payload.viewer_path:
        raise HTTPException(status_code=400, detail="engine_kind=iframe 时 viewer_path 不能为空")

    row = RenderEngine(
        engine_key=payload.engine_key,
        version=payload.version,
        engine_kind=payload.engine_kind,
        viewer_path=payload.viewer_path,
        entry_params=payload.entry_params or {},
        supported_formats=payload.supported_formats or [],
        gpu_tier=payload.gpu_tier,
        max_file_size=payload.max_file_size,
        status=payload.status,
        priority=payload.priority,
        checksum=payload.checksum,
    )
    db.add(row)
    # 阶段 6：注册前记录快照
    await capture_snapshot(db, f"注册引擎版本 {row.engine_key}@{row.version}")
    try:
        await db.commit()
    except IntegrityError:
        # 并发注册同一 (engine_key, version)：唯一约束兜底
        await db.rollback()
        raise HTTPException(status_code=409, detail=f"引擎已存在: {payload.engine_key}@{payload.version}")
    await db.refresh(row)
    logger.info(f"✅ 注册渲染引擎版本: {row.engine_key}@{row.version} ({row.status})")
    return {"success": True, "data": row.to_dict()}


@router.get("/render-strategy")
async def list_render_strategy(
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    result = await db.execute(select(RenderStrategy))
    rows = result.scalars().all()
    return {"success": True, "total": len(rows), "data": [r.to_dict() for r in rows]}


@router.post("/render-strategy")
async def create_render_strategy(
    payload: RenderStrategyCreate,
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    if not payload.engine_chain:
        raise HTTPException(status_code=400, detail="engine_chain 不能为空")

    row = RenderStrategy(
        name=payload.name,
        engine_chain=[item.model_dump() for item in payload.engine_chain],
        rollout=payload.rollout,
    )
    db.add(row)
    # 阶段 6：策略变更前记录快照
    await capture_snapshot(db, f"创建渲染策略 {row.name}")
    try:
        await db.commit()
    except IntegrityError as e:
        await db.rollback()
        raise HTTPException(status_code=409, detail=f"策略创建失败: {e.orig}")
    await db.refresh(row)
    logger.info(f"✅ 创建渲染策略: {row.name} (rollout={row.rollout}%)")
    return {"success": True, "data": row.to_dict()}


# ---------- 阶段 6：配置快照列表 + 回滚 ----------
@router.get("/render-snapshots")
async def list_snapshots(
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """列出所有配置快照（按创建时间倒序），供后台「一键回滚」选择。"""
    result = await db.execute(select(RenderConfigSnapshot).order_by(RenderConfigSnapshot.created_at.desc()))
    rows = result.scalars().all()
    return {"success": True, "total": len(rows), "data": [r.to_dict() for r in rows]}


@router.post("/render-snapshots/{snapshot_id}/restore")
async def restore_snapshot(
    snapshot_id: str,
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    """
    阶段 6 一键回滚：将 render_engines + render_strategy 恢复到指定快照状态。
    采用「清空当前 + 按快照重建」以保证状态严格一致（快照中缺失的引擎/策略将被移除）。
    """
    result = await db.execute(select(RenderConfigSnapshot).where(RenderConfigSnapshot.id == snapshot_id))
    snap = result.scalars().first()
    if not snap:
        raise HTTPException(status_code=404, detail=f"快照不存在: {snapshot_id}")

    snapshot = snap.snapshot or {}
    eng_list = snapshot.get("engines", []) or []
    strat_list = snapshot.get("strategies", []) or []

    # 清空当前两张表（快照即完整状态，无需保留差异）
    current_eng = (await db.execute(select(RenderEngine))).scalars().all()
    current_str = (await db.execute(select(RenderStrategy))).scalars().all()
    for r in current_eng:
        await db.delete(r)
    for r in current_str:
        await db.delete(r)
    await db.flush()

    # 重建 engines（保留原 id，使前端 resolveViewer 缓存按 id 命中的条目同步刷新）
    restored_engine_ids: List[str] = []
    for item in eng_list:
        eid = item.get("id") or str(uuid.uuid4())
        restored_engine_ids.append(eid)
        db.add(RenderEngine(
            id=eid,
            engine_key=item["engine_key"],
            version=item["version"],
            engine_kind=item["engine_kind"],
            viewer_path=item.get("viewer_path"),
            entry_params=item.get("entry_params") or {},
            supported_formats=item.get("supported_formats") or [],
            gpu_tier=item.get("gpu_tier"),
            max_file_size=item.get("max_file_size"),
            is_active=item.get("is_active", True),
            status=item.get("status", "beta"),
            priority=item.get("priority", 0),
            checksum=item.get("checksum"),
            archived_at=None,
        ))
    # 重建 strategies
    for item in strat_list:
        db.add(RenderStrategy(
            id=item.get("id") or str(uuid.uuid4()),
            name=item["name"],
            engine_chain=item.get("engine_chain") or [],
            rollout=item.get("rollout", 100),
        ))

    # 关键：先 flush 让重建的行进入 session 可查询状态，否则下方 capture_snapshot
    # 会读到「已清空、未重建」的空表，导致回滚快照本身变成空配置（破坏 A→B→A 闭环）。
    await db.flush()
    # 回滚本身也记一条快照（此时读到的已是目标快照的完整重建状态），保证可再回滚
    await capture_snapshot(db, f"回滚到快照 {snap.created_at}")
    await db.commit()
    logger.info(f"♻️ 已回滚到快照 {snapshot_id}（engines={len(eng_list)}, strategies={len(strat_list)}）")
    return {
        "success": True,
        "restored": {"engines": len(eng_list), "strategies": len(strat_list)},
        "snapshot_created_at": snap.created_at.isoformat() if snap.created_at else None,
    }
