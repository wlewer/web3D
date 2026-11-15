# -*- coding: utf-8 -*-
"""智能体自我成长 API（经验库 / 改进提案 / 知识缺口）

  POST /system/agent/lessons                 沉淀一条经验（ai 或人工）
  GET  /system/agent/lessons                 经验列表（q/fingerprint/verified）
  POST /system/agent/lessons/{id}/verify     复测通过 → 标为已验证（只有已验证经验参与回答）
  GET  /system/agent/proposals               提案列表（?refresh=1 先用真实数据重新分析）
  POST /system/agent/proposals               提交研究想法 / 人工提案
  POST /system/agent/proposals/{id}/status   采纳 / 驳回 / 完成（人工闭环）
  GET  /system/agent/growth/stats            成长概览（经验数/已验证/待处理提案/知识缺口）
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.dependencies import get_current_user, require_role
from app.models.user import User
from app.services import agent_growth as growth

router = APIRouter()


def _uid(user: User) -> str:
    return str(getattr(user, "username", "") or getattr(user, "id", "") or "")


class LessonBody(BaseModel):
    title: str = Field(..., min_length=2, max_length=200)
    root_cause: str = Field(..., min_length=2, max_length=2000)
    problem: str = Field("", max_length=4000)
    steps: list[str] = Field(default_factory=list)
    evidence: dict = Field(default_factory=dict)
    fingerprint: str = Field("", max_length=300)
    verified: bool = False
    verify_note: str = Field("", max_length=500)


class VerifyBody(BaseModel):
    note: str = Field("", max_length=500)


class ProposalBody(BaseModel):
    """人工提案 / 研究想法：同样必须带"证据 + 验证方法"，避免变成许愿池"""
    title: str = Field(..., min_length=2, max_length=200)
    summary: str = Field("", max_length=1000)
    suggestion: str = Field("", max_length=1000)
    verify_plan: str = Field("", max_length=1000)
    evidence: dict = Field(default_factory=dict)
    kind: str = Field("idea", max_length=32)


class StatusBody(BaseModel):
    status: str = Field(..., pattern="^(draft|accepted|rejected|done)$")
    note: str = Field("", max_length=500)


@router.post("/system/agent/lessons", summary="沉淀一条经验（诊断结论 + 处置步骤 + 证据）")
async def create_lesson(body: LessonBody, current_user: User = Depends(require_role("admin"))):
    try:
        row = growth.add_lesson(
            title=body.title, root_cause=body.root_cause, problem=body.problem,
            steps=body.steps, evidence=body.evidence, fingerprint=body.fingerprint,
            source="manual", created_by=_uid(current_user), verified=body.verified,
            verify_note=body.verify_note,
        )
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))
    return row


@router.get("/system/agent/lessons", summary="经验列表")
async def list_lessons(
    q: str = "", fingerprint: str = "", verified: Optional[bool] = None, limit: int = 50,
    current_user: User = Depends(get_current_user),
):
    rows = growth.list_lessons(q=q, fingerprint=fingerprint, verified=verified, limit=limit)
    return {"lessons": rows, "count": len(rows)}


@router.post("/system/agent/lessons/{lesson_id}/verify", summary="复测通过 → 标记经验已验证")
async def verify_lesson(lesson_id: int, body: VerifyBody, current_user: User = Depends(require_role("admin"))):
    ok = growth.verify_lesson(lesson_id, note=body.note, by=_uid(current_user))
    if not ok:
        raise HTTPException(status_code=404, detail="经验不存在或库不可用")
    return {"ok": True, "id": lesson_id}


@router.get("/system/agent/proposals", summary="改进提案列表（refresh=1 先用真实数据重新分析）")
async def list_proposals(
    status: str = "", refresh: bool = False, current_user: User = Depends(require_role("admin")),
):
    report = growth.generate_proposals() if refresh else None
    rows = growth.list_proposals(status=status)
    return {"proposals": rows, "count": len(rows), "report": report, "stats": growth.stats()}


@router.post("/system/agent/proposals", summary="提交研究想法 / 人工提案")
async def create_proposal(body: ProposalBody, current_user: User = Depends(require_role("admin"))):
    if not body.verify_plan.strip():
        raise HTTPException(status_code=422, detail="必须写清验证方法（verify_plan），否则无法证明有效")
    growth.generate_proposals()  # 确保表已初始化
    growth.upsert_proposal(
        kind=body.kind or "idea",
        dedupe_key=f"idea|{body.title.strip()[:120]}",
        title=body.title, summary=body.summary, evidence=body.evidence,
        suggestion=body.suggestion, verify_plan=body.verify_plan, created_by=_uid(current_user),
    )
    return {"ok": True}


@router.post("/system/agent/proposals/{proposal_id}/status", summary="采纳 / 驳回 / 完成（人工闭环）")
async def set_status(proposal_id: int, body: StatusBody, current_user: User = Depends(require_role("admin"))):
    try:
        ok = growth.set_proposal_status(proposal_id, body.status, by=_uid(current_user), note=body.note)
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    if not ok:
        raise HTTPException(status_code=404, detail="提案不存在或库不可用")
    return {"ok": True, "id": proposal_id, "status": body.status}


@router.get("/system/agent/growth/stats", summary="成长概览")
async def growth_stats(current_user: User = Depends(get_current_user)):
    return growth.stats()
