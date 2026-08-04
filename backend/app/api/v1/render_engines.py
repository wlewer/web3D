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
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Any, Dict, List, Optional

from app.database import get_db
from app.models.render_engine import (
    RenderEngine, RenderStrategy, RenderConfigSnapshot, INITIAL_ENGINES,
)
from loguru import logger

router = APIRouter()


# ---------- Pydantic 模型 ----------
class RenderEngineCreate(BaseModel):
    engine_key: str = Field(..., max_length=32)
    version: str = Field(..., max_length=32)
    engine_kind: str = Field(..., max_length=16)   # iframe/spark/threepipe
    viewer_path: Optional[str] = Field(None, max_length=255)
    entry_params: Optional[Dict[str, Any]] = None
    supported_formats: Optional[List[str]] = None
    gpu_tier: Optional[str] = None
    max_file_size: Optional[int] = None
    status: str = "beta"                            # stable/beta/disabled/archived
    priority: int = 0
    checksum: Optional[str] = Field(None, max_length=64)


class EngineChainItem(BaseModel):
    engine_key: str
    version: Optional[str] = None


class RenderStrategyCreate(BaseModel):
    name: str = Field(..., max_length=64)
    engine_chain: List[EngineChainItem]
    rollout: int = 100


# ---------- 初始 seed ----------
async def ensure_seed_engines(db: AsyncSession) -> None:
    """首次访问时若 render_engines 为空，写入 §3.13.2 初始 6 引擎（v1.0.0 全 stable）。"""
    result = await db.execute(select(RenderEngine).limit(1))
    if result.scalars().first() is not None:
        return
    for item in INITIAL_ENGINES:
        row = RenderEngine(
            engine_key=item["engine_key"],
            version=item["version"],
            engine_kind=item["engine_kind"],
            viewer_path=item["viewer_path"],
            status="stable",
            priority=100,
        )
        db.add(row)
    await db.commit()
    logger.info(f"✅ Seeded {len(INITIAL_ENGINES)} initial render engines (v1.0.0 stable)")


# ---------- 路由 ----------
@router.get("/render-engines")
async def list_render_engines(
    status: Optional[str] = Query(None, description="按 status 过滤: stable/beta/disabled/archived"),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    await ensure_seed_engines(db)
    stmt = select(RenderEngine)
    if status:
        stmt = stmt.where(RenderEngine.status == status)
    stmt = stmt.order_by(RenderEngine.engine_key, RenderEngine.priority.desc())
    result = await db.execute(stmt)
    rows = result.scalars().all()
    return {"success": True, "total": len(rows), "data": [r.to_dict() for r in rows]}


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
    await db.commit()
    await db.refresh(row)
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
    row = RenderStrategy(
        name=payload.name,
        engine_chain=[item.model_dump() for item in payload.engine_chain],
        rollout=payload.rollout,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return {"success": True, "data": row.to_dict()}
