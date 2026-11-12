# -*- coding: utf-8 -*-
"""前端页面心跳 API（渲染进程崩溃检测）"""
from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.dependencies import get_current_user, require_role
from app.models.user import User
from app.services import page_heartbeat as ph

router = APIRouter()


class BeatBody(BaseModel):
    session_id: str = Field(..., min_length=1, max_length=64)
    route: str = Field("", max_length=200)


@router.post("/system/page/heartbeat", summary="页面心跳（每 15s）")
async def heartbeat(body: BeatBody, request: Request, current_user: User = Depends(get_current_user)):
    ua = request.headers.get("user-agent", "")
    username = str(getattr(current_user, "username", "") or "")
    return {"ok": ph.beat(body.session_id, body.route, username, ua)}


@router.post("/system/page/leave", summary="页面正常离开标记")
async def leave(body: BeatBody, current_user: User = Depends(get_current_user)):
    return {"ok": ph.leave(body.session_id)}


@router.get("/system/page/suspects", summary="疑似崩溃页面（调试）")
async def suspects(current_user: User = Depends(require_role("admin"))):
    rows = ph.suspects()
    return {"items": rows, "count": len(rows)}
