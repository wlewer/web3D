"""
3D/4D 录制棚持久化 API（/api/v1/orbit-capture）
==============================================
- 档案：GET 列表 / PUT upsert（created_by + model_key）/ DELETE / POST star
- 用户状态：GET / PUT（每用户一条，保存最近参数与会话锁）
- 全部 get_current_user；归属隔离，越权 404
- 乐观锁：请求带 version 且与服务端不一致 → 409
"""
from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import get_current_user
from app.models.user import User
from app.schemas.orbit_capture import (
    OrbitProfileOut, OrbitProfileSave, OrbitStarIn, OrbitStateOut, OrbitStateSave,
    OrbitTombstoneOut,
)
from app.services import orbit_capture_service as svc

router = APIRouter(prefix="/orbit-capture", tags=["3D/4D 录制棚"])


@router.get("/profiles", response_model=list[OrbitProfileOut], summary="我的录制档案列表")
async def list_profiles(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    rows = await svc.list_profiles(db, user)
    return [svc.profile_to_out(r) for r in rows]


@router.put("/profiles", response_model=OrbitProfileOut, summary="保存/更新录制档案（upsert）")
async def upsert_profile(
    payload: OrbitProfileSave,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    row = await svc.upsert_profile(db, user, payload)
    return svc.profile_to_out(row)


@router.get("/profiles/tombstones", response_model=list[OrbitTombstoneOut], summary="已删除档案墓碑")
async def list_tombstones(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    rows = await svc.list_tombstones(db, user)
    return [{"model_key": r.model_key, "deleted_at": r.deleted_at.isoformat() if r.deleted_at else None} for r in rows]


@router.delete("/profiles/{profile_id}", status_code=status.HTTP_204_NO_CONTENT, summary="删除录制档案")
async def delete_profile(
    profile_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    await svc.delete_profile(db, user, profile_id)
    return None


@router.post("/profiles/{profile_id}/star", response_model=OrbitProfileOut, summary="标星/取消标星")
async def star_profile(
    profile_id: str,
    payload: OrbitStarIn,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    row = await svc.set_starred(db, user, profile_id, payload.starred)
    return svc.profile_to_out(row)


@router.get("/state", response_model=OrbitStateOut, summary="读取我的录制会话参数")
async def get_state(
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    row = await svc.get_state(db, user)
    return svc.state_to_out(row)


@router.put("/state", response_model=OrbitStateOut, summary="保存我的录制会话参数")
async def save_state(
    payload: OrbitStateSave,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    row = await svc.save_state(db, user, payload)
    return svc.state_to_out(row)
