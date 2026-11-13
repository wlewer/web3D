# -*- coding: utf-8 -*-
"""临时产物清理 API（多目录白名单）

  GET  /system/temp/summary      扫描全部目标 + 受保护目录 + 设置
  POST /system/temp/cleanup      清理（target=auto|目标key；默认 dry_run）
  GET  /system/temp/settings     读取设置
  PUT  /system/temp/settings     更新设置
"""
import asyncio
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.dependencies import require_role
from app.models.user import User
from app.services import temp_cleanup as tc

router = APIRouter()


@router.get("/system/temp/summary", summary="临时产物：多目录扫描 + 受保护目录 + 设置")
async def summary(force: bool = Query(False), current_user: User = Depends(require_role("admin"))):
    data = await asyncio.to_thread(tc.scan, force)
    return data


@router.post("/system/temp/cleanup", summary="临时产物：清理（默认预览；红线文件永不删除）")
async def cleanup(
    target: str = Query("auto", description="auto=全部自动目标；或具体目标 key"),
    dry_run: bool = Query(True, description="true=只统计不删除"),
    retention_days: Optional[int] = Query(None, ge=1, le=90),
    current_user: User = Depends(require_role("admin")),
):
    try:
        return await asyncio.to_thread(tc.cleanup, target, dry_run, retention_days)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))


class SettingsBody(BaseModel):
    enabled: Optional[bool] = None
    retention_days: Optional[int] = Field(None, ge=1, le=90)
    warn_gb: Optional[float] = Field(None, ge=0, le=100000)
    critical_gb: Optional[float] = Field(None, ge=0, le=100000)


class FileCleanupBody(BaseModel):
    paths: list[str] = Field(default_factory=list, description="精确删除的文件（相对/绝对，须在白名单内）")
    all_deletable: bool = Field(True, description="paths 为空时：按清单批量删除可删项")
    include_scripts: bool = Field(False, description="批量时是否包含一次性脚本（默认不含，需显式勾选）")
    dry_run: bool = Field(True, description="true=只预览不删除")
    mode: str = Field("all", description="all | auto | manual | script")


@router.get("/system/temp/files", summary="临时产物：文件级清单（临时/测试/一次性脚本，可一键清理）")
async def files(
    mode: str = Query("all", pattern="^(all|auto|manual|script)$"),
    q: str = Query("", max_length=200),
    category: str = Query("", max_length=64),
    page: int = Query(1, ge=1),
    page_size: int = Query(50, ge=10, le=500),
    only_deletable: bool = Query(False),
    current_user: User = Depends(require_role("admin")),
):
    return await asyncio.to_thread(tc.list_files, mode, q, category, page, page_size, only_deletable)


@router.post("/system/temp/cleanup-files", summary="按文件清理（默认预览；红线文件永不删除）")
async def cleanup_files(body: FileCleanupBody, current_user: User = Depends(require_role("admin"))):
    return await asyncio.to_thread(tc.cleanup_files, body.paths or None, body.all_deletable,
                                   body.include_scripts, body.dry_run, body.mode)


@router.get("/system/temp/settings", summary="临时产物：读取清理设置")
async def get_settings(current_user: User = Depends(require_role("admin"))):
    return tc.get_settings()


@router.put("/system/temp/settings", summary="临时产物：更新清理设置")
async def put_settings(body: SettingsBody, current_user: User = Depends(require_role("admin"))):
    try:
        return tc.update_settings(enabled=body.enabled, retention_days=body.retention_days,
                                  warn_gb=body.warn_gb, critical_gb=body.critical_gb)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
