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
import asyncio
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select, delete
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from typing import Any, Dict, Optional

from app.database import get_db
from app.models.render_engine import OfficialRepo, INITIAL_OFFICIAL_REPOS
from app.services.official_repo_probe import probe_repo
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


# ---------- 版本解析（真相来自代码，而非手写常量） ----------
# 由本地探测结果决定的字段
_PROBE_SYNC_FIELDS = ("local_path", "version", "commit", "branch", "status")


async def _resolve_repo_values(item: Dict[str, Any]) -> Dict[str, Any]:
    """
    解析单个仓库的「真实版本元数据」：本地探测优先，探测不到时回退常量基线。

    - 探测成功 → version/commit/local_path/branch 取代码实际状态，status=synced
    - 本地无此仓库 → status=untracked（诚实反映未克隆），其余回退常量基线
    - 探测为阻塞 subprocess，用 asyncio.to_thread 避免阻塞事件循环
    - 返回值含 _probe 键（探测原始结果，供 verify 端点使用）
    """
    paths = item.get("probe_paths") or [item.get("local_path")]
    probe = await asyncio.to_thread(probe_repo, paths or [])

    values: Dict[str, Any] = {
        "local_path": item.get("local_path") or "",
        "version": item.get("version") or "",
        "commit": item.get("commit") or "",
        "branch": item.get("branch", "main"),
        "status": item.get("status", "synced"),
    }

    if not probe.get("exists"):
        values["status"] = "untracked"
        values["_probe"] = probe
        return values

    values.update({
        "local_path": probe["path"] or values["local_path"],
        "version": probe["version"] or values["version"],
        "commit": probe["commit"] or values["commit"],
        "branch": probe["branch"] or values["branch"],
        "status": "synced",
    })
    values["_probe"] = probe
    return values


async def ensure_seed_official_repos(db: AsyncSession) -> None:
    """
    把官方初始清单同步进 official_repos（幂等 upsert，版本取自代码实际状态）。

    - repo_key 不存在 → 插入
    - repo_key 已存在 → 仅当字段有差异时才更新（无差异不写库）
    - version / commit / local_path 由 official_repo_probe 从 git / package.json 探测，
      保证"库里记录 == 代码真实状态"，从根本上消除手写版本号导致的漂移
    - 不删除用户自建记录；display_name / note 仅在为空时兜底补齐
    """
    result = await db.execute(select(OfficialRepo))
    existing = {row.repo_key: row for row in result.scalars().all()}

    added, updated = 0, 0
    for item in INITIAL_OFFICIAL_REPOS:
        key = item["repo_key"]
        row = existing.get(key)
        values = await _resolve_repo_values(item)

        if row is None:
            db.add(OfficialRepo(
                repo_key=key,
                display_name=item["display_name"],
                upstream=item.get("upstream"),
                repo_type=item.get("repo_type"),
                local_path=values["local_path"],
                version=values["version"],
                commit=values["commit"],
                branch=values["branch"],
                status=values["status"],
                note=item.get("note"),
                synced_at=datetime.now(),
            ))
            added += 1
            continue

        changes: Dict[str, Any] = {}
        for field in _PROBE_SYNC_FIELDS:
            if (getattr(row, field) or "") != (values[field] or ""):
                changes[field] = values[field]
        # display_name / note 仅兜底补齐，不覆盖用户已改内容
        if not row.display_name and item.get("display_name"):
            changes["display_name"] = item["display_name"]
        if not row.note and item.get("note"):
            changes["note"] = item["note"]

        if changes:
            for field, value in changes.items():
                setattr(row, field, value)
            # 有实际变更才刷新同步时间（延续"无差异不写库"原则）
            row.synced_at = datetime.now()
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


@router.get("/official-repos/verify")
async def verify_official_repos(db: AsyncSession = Depends(get_db)) -> Dict[str, Any]:
    """
    版本漂移校验（只读，不改数据）：对比「库里记录」与「本地代码实际状态」。

    用途：升级官方仓库后，一眼看出版本号 / 路径 / 状态是否已跟上代码。
    drift=true 即为已漂移，可调用 POST /official-repos/sync-from-local 一键对齐。
    """
    result = await db.execute(select(OfficialRepo))
    rows = {r.repo_key: r for r in result.scalars().all()}

    items: list[Dict[str, Any]] = []
    drifted = 0
    for item in INITIAL_OFFICIAL_REPOS:
        key = item["repo_key"]
        row = rows.get(key)
        values = await _resolve_repo_values(item)
        probe = values.get("_probe", {})

        db_side = None
        if row:
            db_side = {
                "version": row.version,
                "commit": row.commit,
                "local_path": row.local_path,
                "branch": row.branch,
                "status": row.status,
            }

        diff: Dict[str, Any] = {}
        if row:
            for field in _PROBE_SYNC_FIELDS:
                old = getattr(row, field) or ""
                new = values.get(field) or ""
                if old != new:
                    diff[field] = {"db": old, "actual": new}

        drift = (row is None) or bool(diff)
        if drift:
            drifted += 1

        items.append({
            "repo_key": key,
            "display_name": item["display_name"],
            "in_db": row is not None,
            "db": db_side,
            "actual": {
                "version": values["version"],
                "commit": values["commit"],
                "local_path": values["local_path"],
                "branch": values["branch"],
                "status": values["status"],
                "dirty": probe.get("dirty"),
                "version_source": probe.get("source"),
            },
            "diff": diff,
            "drift": drift,
        })

    return {
        "success": True,
        "total": len(items),
        "drifted": drifted,
        "in_sync": drifted == 0,
        "data": items,
    }


@router.post("/official-repos/sync-from-local")
async def sync_official_repos_from_local(db: AsyncSession = Depends(get_db)) -> Dict[str, Any]:
    """
    按本地代码真实状态强制同步 official_repos（版本真相来自 git / package.json）。

    与访问 GET /official-repos 的自动 upsert 等价，但显式触发并返回变更明细，
    便于升级官方仓库后立即核对"版本是否已跟上代码"。
    """
    result = await db.execute(select(OfficialRepo))
    existing = {r.repo_key: r for r in result.scalars().all()}

    changes_log: list[Dict[str, Any]] = []
    added = updated = 0

    for item in INITIAL_OFFICIAL_REPOS:
        key = item["repo_key"]
        row = existing.get(key)
        values = await _resolve_repo_values(item)

        if row is None:
            db.add(OfficialRepo(
                repo_key=key,
                display_name=item["display_name"],
                upstream=item.get("upstream"),
                repo_type=item.get("repo_type"),
                local_path=values["local_path"],
                version=values["version"],
                commit=values["commit"],
                branch=values["branch"],
                status=values["status"],
                note=item.get("note"),
                synced_at=datetime.now(),
            ))
            added += 1
            changes_log.append({
                "repo_key": key,
                "action": "created",
                "to": {k: values[k] for k in _PROBE_SYNC_FIELDS},
            })
            continue

        diff: Dict[str, Any] = {}
        for field in _PROBE_SYNC_FIELDS:
            old = getattr(row, field) or ""
            new = values.get(field) or ""
            if old != new:
                diff[field] = {"from": old, "to": new}
                setattr(row, field, new)

        if not row.display_name and item.get("display_name"):
            row.display_name = item["display_name"]
        if not row.note and item.get("note"):
            row.note = item["note"]

        if diff:
            row.synced_at = datetime.now()
            updated += 1
            changes_log.append({"repo_key": key, "action": "updated", "changes": diff})

    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        logger.debug("official_repos 同步冲突（并发），已回滚")
        raise HTTPException(status_code=409, detail="同步冲突（并发请求），请重试")

    return {
        "success": True,
        "added": added,
        "updated": updated,
        "unchanged": len(INITIAL_OFFICIAL_REPOS) - added - updated,
        "changes": changes_log,
    }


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
