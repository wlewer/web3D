# -*- coding: utf-8 -*-
"""Change Gate 后台只读 API + 手动同步。

  GET  /system/change-gate/changes          列表（status/tier/q/limit/offset）
  GET  /system/change-gate/changes/{id}     详情（投影 + 事件）
  GET  /system/change-gate/summary          汇总
  POST /system/change-gate/sync             手动同步（admin，幂等）
  POST /system/change-gate/changes/{id}/link 关联研发知识项（admin）

边界：同步只读 `.change-gate` 文件、只写投影表；不执行 manifest 命令、不改仓库。
"""
from __future__ import annotations

import asyncio
import json
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import get_current_user, require_role
from app.models.audit_log import AuditLog
from app.models.dev_knowledge import DevItem
from app.models.user import User
from app.services import change_gate

router = APIRouter(prefix="/system/change-gate", tags=["变更闸门"])


def _actor(user: User) -> str:
    return str(getattr(user, "username", "") or getattr(user, "id", "") or "")


class SyncBody(BaseModel):
    dry_run: bool = False
    limit: int = Field(500, ge=1, le=2000)


class LinkBody(BaseModel):
    dev_item_id: str = Field(..., min_length=1, max_length=36)


@router.get("/changes", summary="变更闸门列表（只读投影）")
async def list_changes(
    status: str = "", tier: str = "", q: str = "",
    limit: int = Query(100, ge=1, le=200), offset: int = Query(0, ge=0),
    current_user: User = Depends(get_current_user),
):
    return await asyncio.to_thread(
        change_gate.list_changes, status=status, tier=tier, q=q, limit=limit, offset=offset,
    )


@router.get("/changes/{change_id}", summary="变更闸门详情 + 事件")
async def get_change(change_id: str, current_user: User = Depends(get_current_user)):
    row = await asyncio.to_thread(change_gate.get_change, change_id)
    if row is None:
        raise HTTPException(status_code=404, detail="变更单不存在")
    return row


@router.get("/summary", summary="变更闸门汇总")
async def get_summary(current_user: User = Depends(get_current_user)):
    return await asyncio.to_thread(change_gate.summary)


@router.post("/sync", summary="手动同步本地变更单到投影（幂等）")
async def sync_changes(
    body: SyncBody, db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    result = await asyncio.to_thread(change_gate.sync, body.limit, body.dry_run)
    db.add(AuditLog(
        user_id=str(current_user.id), username=_actor(current_user),
        action="sync", target_type="change_gate", target_id="all",
        target_name="变更闸门同步",
        status="success" if result.get("ok") else "failed",
        detail=json.dumps({
            "dry_run": body.dry_run,
            "checked": result.get("checked"),
            "inserted": result.get("inserted"),
            "updated": result.get("updated"),
            "errors": len(result.get("errors") or []),
            "skipped": bool(result.get("skipped")),
        }, ensure_ascii=False),
    ))
    return result


@router.post("/changes/{change_id}/link", summary="关联研发知识项")
async def link_change(
    change_id: str, body: LinkBody, db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin")),
):
    item_id = (await db.execute(
        select(DevItem.id).where(DevItem.id == body.dev_item_id)
    )).scalar_one_or_none()
    if item_id is None:
        raise HTTPException(status_code=404, detail="研发知识项不存在")
    ok = await asyncio.to_thread(
        change_gate.link_dev_item, change_id, item_id, _actor(current_user),
    )
    if not ok:
        raise HTTPException(status_code=404, detail="变更单不存在")
    db.add(AuditLog(
        user_id=str(current_user.id), username=_actor(current_user),
        action="link", target_type="change_gate", target_id=change_id,
        target_name="关联研发知识项", status="success",
        detail=json.dumps({"dev_item_id": item_id}, ensure_ascii=False),
    ))
    return {"ok": True, "change_id": change_id, "dev_item_id": item_id}
