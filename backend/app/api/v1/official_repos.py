"""
Web3D Backend - PlayCanvas 官方开源套件同步清单 API
Official Repos (backup manifest) API endpoints.

用于引擎中心「官方套件」页签：记录每个官方仓库的本地路径/实际版本/commit/同步日期/状态，
作为后续实验界面选用官方最新版本的备份说明。

  GET    /api/v1/official-repos           列表
  POST   /api/v1/official-repos           新增同步记录
  GET    /api/v1/official-repos/{id}      详情
  PUT    /api/v1/official-repos/{id}      更新
  DELETE /api/v1/official-repos/{id}      删除
  POST   /api/v1/official-repos/reset-seed 重置为官方初始清单（seed）
"""
from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select, delete
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Any, Dict, Optional

from app.database import get_db
from app.models.render_engine import OfficialRepo, INITIAL_OFFICIAL_REPOS
from loguru import logger

router = APIRouter()

VALID_STATUS = {"synced", "outdated", "untracked"}


# ---------- Pydantic 模型 ----------
class OfficialRepoCreate(BaseModel):
    repo_key: str = Field(..., min_length=1, max_length=64)
    display_name: str = Field(..., min_length=1, max_length=64)
    upstream: Optional[str] = None
    repo_type: Optional[str] = None
    local_path: Optional[str] = None
    version: Optional[str] = None
    commit: Optional[str] = None
    branch: Optional[str] = "main"
    synced_at: Optional[str] = None
    status: str = "synced"
    note: Optional[str] = None


class OfficialRepoUpdate(BaseModel):
    display_name: Optional[str] = None
    upstream: Optional[str] = None
    repo_type: Optional[str] = None
    local_path: Optional[str] = None
    version: Optional[str] = None
    commit: Optional[str] = None
    branch: Optional[str] = None
    synced_at: Optional[str] = None
    status: Optional[str] = None
    note: Optional[str] = None


# ---------- seed ----------
# 由 INITIAL_OFFICIAL_REPOS 同步的字段（升级官方仓库后只改常量即可落到库里）
_SEED_SYNC_FIELDS = ("upstream", "repo_type", "local_path", "version", "commit", "status", "note")


async def ensure_seed_official_repos(db: AsyncSession) -> None:
    """
    把官方初始清单 INITIAL_OFFICIAL_REPOS 同步进 official_repos（幂等 upsert）。

    - repo_key 不存在 → 插入
    - repo_key 已存在 → 仅当字段有差异时更新版本元数据。这样"升级官方仓库后
      只改常量"即可自动同步到库，避免源码改了但界面仍显示旧版本
      （历史 bug：v2.32.3 改 v2.32.5 时因旧逻辑"空表才 seed"而从未同步）。
    - 不删除用户自建的多余记录。
    - display_name 仅在为空时兜底补齐，不覆盖用户已改的名称。
    - 无任何差异时不写库，避免每次列表访问都产生 UPDATE。
    """
    result = await db.execute(select(OfficialRepo))
    existing = {row.repo_key: row for row in result.scalars().all()}

    added, updated = 0, 0
    for item in INITIAL_OFFICIAL_REPOS:
        key = item["repo_key"]
        row = existing.get(key)

        if row is None:
            db.add(OfficialRepo(
                repo_key=key,
                display_name=item["display_name"],
                upstream=item.get("upstream"),
                repo_type=item.get("repo_type"),
                local_path=item.get("local_path"),
                version=item.get("version"),
                commit=item.get("commit"),
                branch=item.get("branch", "main"),
                status=item.get("status", "synced"),
                note=item.get("note"),
            ))
            added += 1
            continue

        changes: Dict[str, Any] = {}
        for field in _SEED_SYNC_FIELDS:
            new_val = item.get(field, "synced" if field == "status" else None)
            if new_val is not None and getattr(row, field) != new_val:
                changes[field] = new_val
        # display_name 仅兜底补齐，不覆盖用户改名
        if not row.display_name and item.get("display_name"):
            changes["display_name"] = item["display_name"]

        if changes:
            for field, value in changes.items():
                setattr(row, field, value)
            updated += 1
            logger.debug(f"official_repos[{key}] 同步更新字段: {list(changes)}")

    if not (added or updated):
        return

    try:
        await db.commit()
        logger.info(f"✅ official_repos 同步完成：新增 {added}、更新 {updated}")
    except IntegrityError:
        await db.rollback()
        logger.debug("official_repos 已由并发请求完成同步，跳过")


# ---------- 路由 ----------
@router.get("/official-repos")
async def list_official_repos(
    status: Optional[str] = Query(None, description="按状态过滤: synced/outdated/untracked"),
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    await ensure_seed_official_repos(db)
    stmt = select(OfficialRepo)
    if status:
        if status not in VALID_STATUS:
            raise HTTPException(status_code=400, detail=f"status 必须是 {sorted(VALID_STATUS)} 之一")
        stmt = stmt.where(OfficialRepo.status == status)
    stmt = stmt.order_by(OfficialRepo.created_at.desc())
    result = await db.execute(stmt)
    rows = result.scalars().all()
    return {"success": True, "total": len(rows), "data": [r.to_dict() for r in rows]}


@router.post("/official-repos")
async def create_official_repo(
    payload: OfficialRepoCreate,
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    if payload.status not in VALID_STATUS:
        raise HTTPException(status_code=400, detail=f"status 必须是 {sorted(VALID_STATUS)} 之一")
    repo = OfficialRepo(
        repo_key=payload.repo_key,
        display_name=payload.display_name,
        upstream=payload.upstream,
        repo_type=payload.repo_type,
        local_path=payload.local_path,
        version=payload.version,
        commit=payload.commit,
        branch=payload.branch or "main",
        status=payload.status,
        note=payload.note,
    )
    db.add(repo)
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=409, detail=f"repo_key={payload.repo_key} 已存在")
    await db.refresh(repo)
    return {"success": True, "data": repo.to_dict()}


@router.get("/official-repos/{repo_id}")
async def get_official_repo(repo_id: str, db: AsyncSession = Depends(get_db)) -> Dict[str, Any]:
    row = (await db.execute(select(OfficialRepo).where(OfficialRepo.id == repo_id))).scalars().first()
    if not row:
        raise HTTPException(status_code=404, detail="记录不存在")
    return {"success": True, "data": row.to_dict()}


@router.put("/official-repos/{repo_id}")
async def update_official_repo(
    repo_id: str,
    payload: OfficialRepoUpdate,
    db: AsyncSession = Depends(get_db),
) -> Dict[str, Any]:
    row = (await db.execute(select(OfficialRepo).where(OfficialRepo.id == repo_id))).scalars().first()
    if not row:
        raise HTTPException(status_code=404, detail="记录不存在")
    data = payload.model_dump(exclude_unset=True)
    if "status" in data and data["status"] not in VALID_STATUS:
        raise HTTPException(status_code=400, detail=f"status 必须是 {sorted(VALID_STATUS)} 之一")
    for k, v in data.items():
        setattr(row, k, v)
    await db.commit()
    await db.refresh(row)
    return {"success": True, "data": row.to_dict()}


@router.delete("/official-repos/{repo_id}")
async def delete_official_repo(repo_id: str, db: AsyncSession = Depends(get_db)) -> Dict[str, Any]:
    row = (await db.execute(select(OfficialRepo).where(OfficialRepo.id == repo_id))).scalars().first()
    if not row:
        raise HTTPException(status_code=404, detail="记录不存在")
    await db.execute(delete(OfficialRepo).where(OfficialRepo.id == repo_id))
    await db.commit()
    return {"success": True, "message": "已删除"}


@router.post("/official-repos/reset-seed")
async def reset_seed_official_repos(db: AsyncSession = Depends(get_db)) -> Dict[str, Any]:
    """清空并重置为官方初始清单（用于恢复默认备份说明）"""
    await db.execute(delete(OfficialRepo))
    await ensure_seed_official_repos(db)
    result = await db.execute(select(OfficialRepo))
    rows = result.scalars().all()
    return {"success": True, "total": len(rows), "data": [r.to_dict() for r in rows]}
