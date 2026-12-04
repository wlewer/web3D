"""Immutable capture-session passports for the recording → OpenSplat loop."""
from __future__ import annotations

from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.orbit_capture import OrbitCaptureSession


def canonical_json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def sha256_text(value: str) -> str:
    return hashlib.sha256(value.encode("utf-8")).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def hash_import_package(destination: Path, record: dict) -> tuple[str, str, dict]:
    """Hash the normalized import manifest and the actual file contents."""
    frames = []
    for item in record.get("frames", []):
        name = str(item.get("name") or "")
        path = destination / "images" / name
        if not name or not path.is_file():
            continue
        frames.append({
            "name": name,
            "size": path.stat().st_size,
            "sha256": sha256_file(path),
        })
    frames.sort(key=lambda item: item["name"])
    poses_path = destination / "poses.json"
    poses_sha = sha256_file(poses_path) if poses_path.is_file() else ""
    # Content identity intentionally excludes uid/created_at/owner: retries of the
    # same payload must converge to one passport.
    manifest = {
        "source": record.get("source"),
        "meta": record.get("meta") or {},
        "frames": frames,
        "poses_sha256": poses_sha,
        "has_poses": bool(record.get("has_poses")),
    }
    manifest_sha = sha256_text(canonical_json(manifest))
    artifact_sha = sha256_text(canonical_json({**manifest, "manifest_sha256": manifest_sha}))
    enriched = dict(record)
    enriched["frames"] = [
        {**item, "sha256": next((f["sha256"] for f in frames if f["name"] == item.get("name")), "")}
        for item in record.get("frames", [])
    ]
    enriched["manifest_sha256"] = manifest_sha
    enriched["artifact_sha256"] = artifact_sha
    return artifact_sha, manifest_sha, enriched


def _family_key(model_key: str, meta: dict, import_uid: str) -> str:
    value = (
        model_key
        or meta.get("familyKey")
        or meta.get("trainTarget")
        or meta.get("sceneId")
        or import_uid
    )
    return str(value)[:120]


def _relative_artifact(destination: Path) -> str:
    try:
        return str(destination.relative_to(Path(settings.MODELS_DIR).parent))
    except ValueError:
        return str(destination)


async def by_token(db: AsyncSession, user_id: str, token: str) -> OrbitCaptureSession | None:
    if not token:
        return None
    result = await db.execute(select(OrbitCaptureSession).where(
        OrbitCaptureSession.capture_token == token,
        OrbitCaptureSession.created_by == user_id,
    ))
    return result.scalar_one_or_none()


async def by_import(db: AsyncSession, import_uid: str) -> OrbitCaptureSession | None:
    if not import_uid:
        return None
    result = await db.execute(select(OrbitCaptureSession).where(
        OrbitCaptureSession.import_uid == import_uid,
    ))
    return result.scalar_one_or_none()


async def create_session(
    db: AsyncSession,
    *,
    user_id: str,
    import_uid: str,
    destination: Path,
    record: dict,
    profile_id: str,
    model_key: str,
    family_key: str,
    capture_token: str,
    artifact_sha256: str,
    manifest_sha256: str,
) -> tuple[OrbitCaptureSession, bool]:
    """Create one passport, or return an existing content-identical one."""
    meta = record.get("meta") or {}
    token = (capture_token or f"auto:{user_id[-8:]}:{artifact_sha256}")[:80]
    existing = await by_token(db, user_id, token)
    if existing is not None:
        if existing.artifact_sha256 != artifact_sha256:
            raise ValueError("capture_token 已用于不同内容")
        return existing, False
    existing = await by_import(db, import_uid)
    if existing is not None:
        if existing.created_by != user_id:
            raise ValueError("import_uid 已被其他用户占用")
        if existing.artifact_sha256 != artifact_sha256:
            raise ValueError("import_uid 已绑定其他内容")
        return existing, False

    client_grade = str(meta.get("clientGrade") or meta.get("grade") or "unknown")[:8]
    client_blockers = meta.get("clientBlockers") or meta.get("blockers") or []
    session = OrbitCaptureSession(
        capture_token=token,
        import_uid=import_uid,
        profile_id=profile_id or None,
        created_by=user_id,
        family_key=(family_key or _family_key(model_key, meta, import_uid))[:120],
        model_key=model_key[:512],
        work_ref=str(meta.get("workId") or meta.get("workRef") or "")[:160],
        scene_ref=str(meta.get("sceneId") or meta.get("sceneRef") or "")[:160],
        status="imported",
        grade=client_grade,
        grade_reason={
            "source": "client_claim",
            "client_grade": client_grade,
            "client_blockers": client_blockers,
        },
        frame_count=int(record.get("frame_count") or 0),
        manifest_json={
            **meta,
            "has_poses": bool(record.get("has_poses")),
            "frames": record.get("frames") or [],
            "manifest_sha256": manifest_sha256,
        },
        artifact_uri=_relative_artifact(destination),
        artifact_sha256=artifact_sha256,
        manifest_sha256=manifest_sha256,
    )
    db.add(session)
    try:
        await db.commit()
    except IntegrityError:
        # Concurrent retries can race between by_token/by_import and INSERT.
        await db.rollback()
        existing = await by_token(db, user_id, token)
        if existing is not None and existing.artifact_sha256 == artifact_sha256:
            return existing, False
        existing = await by_import(db, import_uid)
        if (
            existing is not None
            and existing.created_by == user_id
            and existing.artifact_sha256 == artifact_sha256
        ):
            return existing, False
        raise ValueError("capture_token 或 import_uid 已被占用")
    await db.refresh(session)
    return session, True


def session_to_dict(session: OrbitCaptureSession) -> dict:
    return {
        "id": session.id,
        "capture_token": session.capture_token,
        "import_uid": session.import_uid,
        "profile_id": session.profile_id,
        "created_by": session.created_by,
        "family_key": session.family_key,
        "model_key": session.model_key,
        "work_ref": session.work_ref,
        "scene_ref": session.scene_ref,
        "status": session.status,
        "grade": session.grade,
        "grade_reason": session.grade_reason or {},
        "frame_count": session.frame_count,
        "manifest": session.manifest_json or {},
        "artifact_uri": session.artifact_uri,
        "artifact_sha256": session.artifact_sha256,
        "manifest_sha256": session.manifest_sha256,
        "created_at": session.created_at,
        "finished_at": session.finished_at,
        "updated_at": session.updated_at,
    }


async def mark_status(db: AsyncSession, import_uid: str, status: str, finish: bool = False) -> None:
    session = await by_import(db, import_uid)
    if session is None:
        return
    # 已归档的包已有可用成品；后续重跑失败不能把会话降级，否则模型导出/档案会漏掉它
    if status == "failed" and (session.status or "") == "archived":
        return
    session.status = status
    if finish and session.finished_at is None:
        session.finished_at = datetime.now(timezone.utc)
    await db.commit()


async def mark_status_external(import_uid: str, status: str, finish: bool = False) -> None:
    if not import_uid or not status:
        return
    from app.database import async_session_maker
    async with async_session_maker() as db:
        await mark_status(db, import_uid, status, finish=finish)


def resolve_family(session: OrbitCaptureSession | None, meta: dict | None = None, import_uid: str = "") -> str:
    if session is not None and session.family_key:
        return session.family_key
    return _family_key("", meta or {}, import_uid)
