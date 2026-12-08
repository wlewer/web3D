# -*- coding: utf-8 -*-
"""L1-L4 视觉特效档案 API（只读解析；后台编辑在 P2 接入）

  GET /system/effects/profile   — 按引擎/菜单/模型解析最终档案（viewer 直接消费）
  GET /system/effects/profiles  — 档案列表（预览/后台待接）
"""
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.dependencies import require_role
from app.models.user import User
from app.services import effects_profile

router = APIRouter()


@router.get("/system/effects/profile", summary="L1-L4 特效档案（引擎→菜单→模型解析）")
async def get_effects_profile(
    engine_key: str = Query("", max_length=64, description="如 viewer26 / spark"),
    engine_version: str = Query("", max_length=64, description="引擎版本（可选，精确匹配 render_engines.version）"),
    menu_id: str = Query("", max_length=36),
    model_id: str = Query("", max_length=36),
    key: str = Query("", max_length=64, description="直接指定档案 key（预览/排障）"),
):
    return await effects_profile.resolve(
        engine_key=engine_key, engine_version=engine_version, menu_id=menu_id, model_id=model_id, key=key,
    )


@router.get("/system/effects/profiles", summary="L1-L4 特效档案列表（只读）")
async def list_effects_profiles():
    return {"items": await effects_profile.list_profiles()}


class ProfileSaveBody(BaseModel):
    payload: dict = Field(..., description="wb-effects/v1 档案")
    name: Optional[str] = Field(None, max_length=120)
    status: Optional[str] = Field("published", max_length=20)


@router.get("/system/effects/profiles/{key}", summary="L1-L4 特效档案（完整 payload）")
async def get_effects_profile_by_key(key: str):
    row = await effects_profile.get_profile(key)
    if not row:
        raise HTTPException(status_code=404, detail="profile not found")
    return row


@router.put("/system/effects/profiles/{key}", summary="L1-L4 特效档案：保存/发布（admin，版本+1，审计）")
async def save_effects_profile(
    key: str,
    body: ProfileSaveBody,
    current_user: User = Depends(require_role("admin")),
):
    try:
        return await effects_profile.save_profile(
            key, body.payload, name=body.name or "", status=body.status or "published",
            actor_id=getattr(current_user, "id", "") or "",
            actor_name=getattr(current_user, "username", "") or "",
        )
    except effects_profile.ProfileValidationError as e:
        raise HTTPException(status_code=400, detail=str(e))


class PatternReportBody(BaseModel):
    patterns: list[dict] = Field(default_factory=list)


class PatternUpdateBody(BaseModel):
    enabled: Optional[bool] = None
    sort: Optional[int] = None
    clear_sort: bool = False
    default_params: Optional[dict] = None


@router.post("/system/effects/patterns/report", summary="图案目录上报（viewer 自报 key/label/knobs）")
async def report_effect_patterns(body: PatternReportBody):
    return await effects_profile.report_patterns(body.patterns)


@router.get("/system/effects/patterns", summary="图案目录（含后台覆盖：enabled/sort/default_params）")
async def list_effect_patterns():
    items = await effects_profile.list_patterns()
    return {"items": items, "count": len(items)}


@router.put("/system/effects/patterns/{key}", summary="图案覆盖：启停/排序/默认参数（admin，审计）")
async def update_effect_pattern(
    key: str,
    body: PatternUpdateBody,
    current_user: User = Depends(require_role("admin")),
):
    try:
        return await effects_profile.update_pattern(
            key, enabled=body.enabled, sort=body.sort, default_params=body.default_params,
            clear_sort=body.clear_sort,
            actor_id=getattr(current_user, "id", "") or "",
            actor_name=getattr(current_user, "username", "") or "",
        )
    except effects_profile.ProfileValidationError as e:
        raise HTTPException(status_code=400, detail=str(e))

class PresetCreateBody(BaseModel):
    key: str = Field(..., max_length=64, description="预设唯一 key（建议 preset:xxx）")
    label: str = Field("", max_length=120)
    base: str = Field(..., max_length=64, description="基准算法 key（m23 内置）")
    default_params: dict = Field(default_factory=dict)
    enabled: bool = True
    sort: Optional[int] = None


@router.post("/system/effects/patterns/presets", summary="图案预设：新建变体（admin，审计）")
async def create_effect_preset(
    body: PresetCreateBody,
    current_user: User = Depends(require_role("admin")),
):
    try:
        return await effects_profile.create_preset(
            body.key, body.label, body.base, default_params=body.default_params,
            enabled=body.enabled, sort=body.sort,
            actor_id=getattr(current_user, "id", "") or "",
            actor_name=getattr(current_user, "username", "") or "",
        )
    except effects_profile.ProfileValidationError as e:
        raise HTTPException(status_code=400, detail=str(e))


@router.delete("/system/effects/patterns/presets/{key}", summary="图案预设：删除（admin，审计）")
async def delete_effect_preset(
    key: str,
    current_user: User = Depends(require_role("admin")),
):
    try:
        return await effects_profile.delete_preset(
            key,
            actor_id=getattr(current_user, "id", "") or "",
            actor_name=getattr(current_user, "username", "") or "",
        )
    except effects_profile.ProfileValidationError as e:
        raise HTTPException(status_code=400, detail=str(e))
