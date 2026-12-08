"""
3D/4D 录制棚持久化服务
======================
- 档案：按 created_by + model_key 唯一；版本乐观锁；用户隔离（越权 404）
- 状态：每用户一条；保存最近参数与会话锁
所有查询一律限定 `created_by == 当前用户`，不做管理员跨用户改写。
"""
from __future__ import annotations

from datetime import datetime, timezone
from urllib.parse import unquote

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.orbit_capture import OrbitCaptureProfile, OrbitCaptureUserState
from app.models.user import User
from app.schemas.orbit_capture import OrbitProfileSave, OrbitStateSave


def _owner(user: User) -> str:
    uid = getattr(user, "id", None)
    if not uid:
        raise HTTPException(status_code=401, detail="未登录")
    return str(uid)


def _pct_decode(s: str | None) -> str | None:
    """档案名/键归一：URL 百分号编码解码。

    中文模型名的 model_key 会被某些路径编码成 %XX 形式，导致同一模型
    建出两个档案（如 心脏.glb 与编码名各一行）。入口统一解码，
    编码/解码两种形态收敛到同一行（2026-12-08 修复，用户确认影响小可执行）。
    unquote 对无编码字符串与非法转义（如 "50%off"）原样返回，安全。
    """
    if not s:
        return s
    try:
        d = unquote(str(s))
    except Exception:
        return s
    return d if d and d != s else s


def _iso(dt: datetime | None) -> str | None:
    """统一输出带时区的 UTC ISO：SQLite 的 DateTime(timezone=True) 读回来常是 naive，
    直接 isoformat 会让前端按本地时间解析，墓碑/更新时间判断整体偏移。"""
    if dt is None:
        return None
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def profile_to_out(row: OrbitCaptureProfile) -> dict:
    return {
        "id": row.id,
        "model_key": row.model_key,
        "model_name": row.model_name,
        "kind": row.kind,
        "hint": row.hint,
        "url": row.url,
        "snapshot": row.snapshot or {},
        "snapshot_v": int(row.snapshot_v or 1),
        "summary": row.summary or {},
        "runs": row.runs or [],
        "frames": int(row.frames or 0),
        "pass_rate": float(row.pass_rate or 0),
        "poster_data": row.poster_data,
        "gallery_data": row.gallery_data or [],
        "starred": bool(row.starred),
        "starred_at": _iso(row.starred_at),
        "version": int(row.version or 1),
        "created_at": _iso(row.created_at),
        "updated_at": _iso(row.updated_at),
    }


def state_to_out(row: OrbitCaptureUserState | None) -> dict:
    if row is None:
        return {"session": {}, "locks": {}, "client_saved_at": None, "version": 0, "updated_at": None}
    return {
        "session": row.session or {},
        "locks": row.locks or {},
        "client_saved_at": row.client_saved_at,
        "version": int(row.version or 1),
        "updated_at": _iso(row.updated_at),
    }


async def list_profiles(db: AsyncSession, user: User) -> list[OrbitCaptureProfile]:
    owner = _owner(user)
    rows = (await db.execute(
        select(OrbitCaptureProfile)
        .where(
            OrbitCaptureProfile.created_by == owner,
            OrbitCaptureProfile.deleted_at.is_(None),
        )
        .order_by(OrbitCaptureProfile.updated_at.desc())
    )).scalars().all()
    return list(rows)


async def list_tombstones(db: AsyncSession, user: User) -> list[OrbitCaptureProfile]:
    """已删除档案的墓碑（model_key + deleted_at），供其他设备删除本地副本。"""
    owner = _owner(user)
    rows = (await db.execute(
        select(OrbitCaptureProfile)
        .where(
            OrbitCaptureProfile.created_by == owner,
            OrbitCaptureProfile.deleted_at.is_not(None),
        )
        .order_by(OrbitCaptureProfile.deleted_at.desc())
        .limit(500)
    )).scalars().all()
    return list(rows)


async def upsert_profile(db: AsyncSession, user: User, payload: OrbitProfileSave) -> OrbitCaptureProfile:
    owner = _owner(user)
    mk = _pct_decode(payload.model_key) or payload.model_key
    row = (await db.execute(
        select(OrbitCaptureProfile).where(
            OrbitCaptureProfile.created_by == owner,
            OrbitCaptureProfile.model_key == mk,
        )
    )).scalar_one_or_none()
    if row is None and mk != payload.model_key:
        # 兼容历史编码行：同一模型以编码键存过 → 收编到解码键下
        row = (await db.execute(
            select(OrbitCaptureProfile).where(
                OrbitCaptureProfile.created_by == owner,
                OrbitCaptureProfile.model_key == payload.model_key,
            )
        )).scalar_one_or_none()

    now = datetime.now(timezone.utc)
    if row is None:
        row = OrbitCaptureProfile(
            tenant_id=getattr(user, "tenant_id", None),
            created_by=owner,
            model_key=mk,
            version=1,
            starred=bool(payload.starred),
            starred_at=now if payload.starred else None,
        )
        db.add(row)
    else:
        row.model_key = mk  # 收编/自愈：历史编码键统一为解码键
        if payload.version is not None and int(payload.version) != int(row.version or 1):
            raise HTTPException(
                status_code=409,
                detail=f"档案已被更新（服务端 v{row.version}，提交 v{payload.version}），请刷新后重试",
            )
        if payload.starred is not None and bool(payload.starred) != bool(row.starred):
            row.starred = bool(payload.starred)
            row.starred_at = now if payload.starred else None
        row.version = int(row.version or 1) + 1

    row.deleted_at = None  # 软删过的行在 upsert 时复活，避免唯一约束冲突与“删了又回来”
    row.model_name = _pct_decode(payload.model_name) or payload.model_name
    row.kind = payload.kind
    row.hint = payload.hint
    row.url = payload.url
    row.snapshot = payload.snapshot or {}
    row.snapshot_v = int(payload.snapshot_v or 1)
    row.summary = payload.summary or {}
    row.runs = payload.runs or []
    row.frames = int(payload.frames or 0)
    row.pass_rate = float(payload.pass_rate or 0)
    # 图片：上传新图才覆盖；未带图时保留原图，避免局部更新把海报清空
    if payload.poster_data is not None:
        row.poster_data = payload.poster_data
    if payload.gallery_data is not None:
        row.gallery_data = payload.gallery_data[:8]

    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=409, detail="档案刚被并发创建，请重新载入后再保存") from None
    await db.refresh(row)
    return row


async def delete_profile(db: AsyncSession, user: User, profile_id: str) -> None:
    owner = _owner(user)
    row = (await db.execute(
        select(OrbitCaptureProfile).where(
            OrbitCaptureProfile.id == profile_id,
            OrbitCaptureProfile.created_by == owner,
            OrbitCaptureProfile.deleted_at.is_(None),
        )
    )).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="档案不存在")
    # 软删：保留墓碑供其他设备同步删除；upsert 可复活
    row.deleted_at = datetime.now(timezone.utc)
    row.version = int(row.version or 1) + 1
    await db.commit()


async def set_starred(db: AsyncSession, user: User, profile_id: str, starred: bool) -> OrbitCaptureProfile:
    owner = _owner(user)
    row = (await db.execute(
        select(OrbitCaptureProfile).where(
            OrbitCaptureProfile.id == profile_id,
            OrbitCaptureProfile.created_by == owner,
            OrbitCaptureProfile.deleted_at.is_(None),
        )
    )).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="档案不存在")
    row.starred = bool(starred)
    row.starred_at = datetime.now(timezone.utc) if starred else None
    row.version = int(row.version or 1) + 1
    await db.commit()
    await db.refresh(row)
    return row


async def get_state(db: AsyncSession, user: User) -> OrbitCaptureUserState | None:
    owner = _owner(user)
    return (await db.execute(
        select(OrbitCaptureUserState).where(OrbitCaptureUserState.created_by == owner)
    )).scalar_one_or_none()


async def save_state(db: AsyncSession, user: User, payload: OrbitStateSave) -> OrbitCaptureUserState:
    owner = _owner(user)
    row = await get_state(db, user)
    if row is None:
        row = OrbitCaptureUserState(
            tenant_id=getattr(user, "tenant_id", None),
            created_by=owner,
            version=1,
        )
        db.add(row)
    else:
        if payload.version is not None and int(payload.version) != int(row.version or 1):
            raise HTTPException(
                status_code=409,
                detail=f"用户状态已被更新（服务端 v{row.version}，提交 v{payload.version}）",
            )
        row.version = int(row.version or 1) + 1

    row.session = payload.session or {}
    row.locks = payload.locks or {}
    row.client_saved_at = payload.client_saved_at
    try:
        await db.commit()
    except IntegrityError:
        await db.rollback()
        raise HTTPException(status_code=409, detail="用户状态刚被并发创建，请重试") from None
    await db.refresh(row)
    return row
