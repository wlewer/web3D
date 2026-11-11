# -*- coding: utf-8 -*-
"""智能体工具调用审计 API（审计闭环入口）

  POST /api/v1/system/agent/audit        批量上报（前端 sink 调用；任何已登录用户）
  GET  /api/v1/system/agent/audit        查询（admin）
  GET  /api/v1/system/agent/audit/stats  概览（admin）

安全：只收摘要（args/result 由服务端再脱敏一遍）；上报永不因失败影响业务（返回 200 + written 数）。
"""
from typing import List, Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.dependencies import get_current_user, require_role
from app.models.user import User
from app.services import agent_audit as audit

router = APIRouter()


class AuditItem(BaseModel):
    tool: str = Field(..., max_length=128)
    risk: Optional[str] = None
    ok: bool = False
    error: Optional[str] = None
    duration_ms: Optional[int] = 0
    args: Optional[object] = None            # 服务端会脱敏+截断，不落原文
    result: Optional[object] = None
    ts: Optional[str] = None
    fallback_from: Optional[str] = None


class AuditBatch(BaseModel):
    session_id: Optional[str] = None
    plane: Optional[str] = "admin"
    items: List[AuditItem] = Field(default_factory=list)


@router.post("/system/agent/audit", summary="上报智能体工具调用（批量，审计闭环）")
async def post_audit(body: AuditBatch, current_user: User = Depends(get_current_user)):
    written = audit.record_batch(
        [i.dict() for i in body.items],
        session_id=body.session_id,
        user_id=str(getattr(current_user, "id", "") or ""),
        actor="ai",
        plane=(body.plane or "admin"),
    )
    return {"ok": True, "written": written}


@router.get("/system/agent/audit", summary="查询智能体工具调用轨迹（admin）")
async def get_audit(
    limit: int = 100,
    session_id: Optional[str] = None,
    tool: Optional[str] = None,
    only_error: bool = False,
    current_user: User = Depends(require_role("admin")),
):
    rows = audit.list_calls(limit=limit, session_id=session_id, tool=tool, only_error=only_error)
    return {"calls": rows, "count": len(rows)}


@router.get("/system/agent/audit/stats", summary="智能体工具调用概览（admin）")
async def get_audit_stats(hours: int = 24, current_user: User = Depends(require_role("admin"))):
    return audit.stats(hours=hours)
