"""数字舞台任务队列 API（P2）。

- 按登录用户隔离；不带 Worker 执行逻辑（GPU 训练在外部 Worker）。
- 状态机：queued → running → succeeded/failed；queued/running 可取消。
"""
import json
import uuid
from datetime import datetime, timezone
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import get_current_user
from app.models.stage_job import StageJob
from app.models.user import User

router = APIRouter(prefix="/stage-jobs", tags=["数字舞台任务"])

VALID_KINDS = {"avatar"}
VALID_STATUS = {"queued", "running", "succeeded", "failed", "cancelled"}


class StageJobCreate(BaseModel):
    kind: str = Field(default="avatar")
    input_url: Optional[str] = Field(default=None, max_length=1024)
    params: Optional[dict] = None


def _owned(job: Optional[StageJob], user_id: str) -> StageJob:
    if not job or job.user_id != user_id:
        raise HTTPException(status_code=404, detail="任务不存在")
    return job


@router.post("")
async def create_stage_job(
    body: StageJobCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if body.kind not in VALID_KINDS:
        raise HTTPException(status_code=422, detail=f"不支持的任务类型：{body.kind}")
    job = StageJob(
        id=str(uuid.uuid4()),
        user_id=str(current_user.id),
        kind=body.kind,
        status="queued",
        progress=0,
        input_url=body.input_url,
        params_json=json.dumps(body.params, ensure_ascii=False) if body.params is not None else None,
    )
    db.add(job)
    await db.commit()
    await db.refresh(job)
    return {"success": True, "data": job.to_dict()}


@router.get("")
async def list_stage_jobs(
    status: Optional[str] = Query(default=None),
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    if status is not None and status not in VALID_STATUS:
        raise HTTPException(status_code=422, detail=f"非法状态：{status}")
    where = [StageJob.user_id == str(current_user.id)]
    if status:
        where.append(StageJob.status == status)
    total = (await db.execute(select(func.count()).select_from(StageJob).where(*where))).scalar_one()
    rows = (await db.execute(
        select(StageJob).where(*where).order_by(StageJob.created_at.desc()).limit(limit).offset(offset)
    )).scalars().all()
    return {"success": True, "total": total, "data": [r.to_dict() for r in rows]}


@router.get("/{job_id}")
async def get_stage_job(
    job_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    job = (await db.execute(select(StageJob).where(StageJob.id == job_id))).scalar_one_or_none()
    return {"success": True, "data": _owned(job, str(current_user.id)).to_dict()}


@router.post("/{job_id}/cancel")
async def cancel_stage_job(
    job_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    job = _owned(
        (await db.execute(select(StageJob).where(StageJob.id == job_id))).scalar_one_or_none(),
        str(current_user.id),
    )
    if job.status not in {"queued", "running"}:
        raise HTTPException(status_code=409, detail=f"当前状态不可取消：{job.status}")
    job.status = "cancelled"
    job.finished_at = datetime.now(timezone.utc)
    job.message = "用户取消"
    await db.commit()
    await db.refresh(job)
    return {"success": True, "data": job.to_dict()}
