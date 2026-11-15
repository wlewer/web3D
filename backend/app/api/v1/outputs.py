# -*- coding: utf-8 -*-
"""临时产物清理 API（outputs/ 目录）

  GET  /system/outputs/summary        扫描结果 + 设置 + 上次清理记录
  POST /system/outputs/cleanup        按保留期清理（默认 dry_run=true 只预览）
  GET  /system/outputs/settings       读取设置（enabled / retention_days / 阈值）
  PUT  /system/outputs/settings       更新设置
"""
import asyncio
from typing import Optional

from fastapi import APIRouter, Depends, Query
from pydantic import BaseModel, Field

from app.dependencies import require_role
from app.models.user import User
from app.services import outputs_cleanup as oc

router = APIRouter()


@router.get("/system/outputs/summary", summary="临时产物：扫描统计 + 设置 + 上次清理")
async def summary(force: bool = Query(False), current_user: User = Depends(require_role("admin"))):
    scan = await asyncio.to_thread(oc.scan, force)
    return {"scan": scan, "settings": oc.get_settings()}


@router.post("/system/outputs/cleanup", summary="临时产物：按保留期清理（默认预览）")
async def cleanup(
    dry_run: bool = Query(True, description="true=只统计不删除"),
    retention_days: Optional[int] = Query(None, ge=1, le=90),
    current_user: User = Depends(require_role("admin")),
):
    try:
        result = await asyncio.to_thread(oc.cleanup, dry_run, retention_days)
    except ValueError as e:
        from fastapi import HTTPException
        raise HTTPException(status_code=422, detail=str(e))
    return result


class SettingsBody(BaseModel):
    enabled: Optional[bool] = None
    retention_days: Optional[int] = Field(None, ge=1, le=90)
    warn_gb: Optional[float] = Field(None, ge=0, le=100000)
    critical_gb: Optional[float] = Field(None, ge=0, le=100000)


@router.get("/system/outputs/settings", summary="临时产物：读取清理设置")
async def get_settings(current_user: User = Depends(require_role("admin"))):
    return oc.get_settings()


@router.put("/system/outputs/settings", summary="临时产物：更新清理设置")
async def put_settings(body: SettingsBody, current_user: User = Depends(require_role("admin"))):
    try:
        return oc.update_settings(enabled=body.enabled, retention_days=body.retention_days,
                                  warn_gb=body.warn_gb, critical_gb=body.critical_gb)
    except ValueError as e:
        from fastapi import HTTPException
        raise HTTPException(status_code=422, detail=str(e))
