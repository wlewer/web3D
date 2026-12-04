"""
3D/4D 录制棚持久化 API（/api/v1/orbit-capture）
==============================================
- 档案：GET 列表 / PUT upsert（created_by + model_key）/ DELETE / POST star
- 用户状态：GET / PUT（每用户一条，保存最近参数与会话锁）
- 全部 get_current_user；归属隔离，越权 404
- 乐观锁：请求带 version 且与服务端不一致 → 409
"""
from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import desc, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import get_current_user
from app.models.dev_knowledge import DevModelRun
from app.models.opensplat_task import OpenSplatTask
from app.models.orbit_capture import OrbitCaptureSession
from app.models.user import User
from app.services.capture_session import session_to_dict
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


def _owned_session(session: OrbitCaptureSession | None, user: User) -> OrbitCaptureSession:
    if session is None or (
        session.created_by != str(user.id) and getattr(user, "role", "") != "admin"
    ):
        raise HTTPException(status_code=404, detail="录制会话不存在")
    return session


@router.get("/sessions", summary="我的录制护照列表")
async def list_capture_sessions(
    model_key: str = "",
    limit: int = Query(50, ge=1, le=200),
    offset: int = Query(0, ge=0),
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    stmt = select(OrbitCaptureSession).where(OrbitCaptureSession.created_by == str(user.id))
    if model_key:
        stmt = stmt.where(OrbitCaptureSession.model_key == model_key)
    rows = (await db.execute(
        stmt.order_by(desc(OrbitCaptureSession.created_at)).offset(offset).limit(limit)
    )).scalars().all()
    return {"sessions": [session_to_dict(row) for row in rows]}


@router.get("/sessions/{session_id}", summary="录制护照详情")
async def get_capture_session(
    session_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    session = _owned_session(await db.get(OrbitCaptureSession, session_id), user)
    return session_to_dict(session)


@router.get("/sessions/{session_id}/lineage", summary="录制护照到模型版本的血缘")
async def get_capture_lineage(
    session_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(get_current_user),
):
    session = _owned_session(await db.get(OrbitCaptureSession, session_id), user)
    tasks = (await db.execute(
        select(OpenSplatTask).where(OpenSplatTask.capture_session_id == session.id)
        .order_by(desc(OpenSplatTask.created_at))
    )).scalars().all()
    runs = (await db.execute(
        select(DevModelRun).where(DevModelRun.capture_session_id == session.id)
        .order_by(desc(DevModelRun.created_at))
    )).scalars().all()
    return {
        "session": session_to_dict(session),
        "tasks": [
            {
                "uid": row.uid,
                "status": row.status,
                "task_type": row.task_type,
                "import_uid": row.import_uid,
                "created_at": row.created_at,
                "finished_at": row.finished_at,
            }
            for row in tasks
        ],
        "models": [
            {
                "uid": row.uid,
                "family_key": row.family_key,
                "version_label": row.version_label,
                "status": row.status,
                "gate_status": row.gate_status,
                "promotion_stage": row.promotion_stage,
                "artifact_sha256": row.artifact_sha256,
                "created_at": row.created_at,
            }
            for row in runs
        ],
    }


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
