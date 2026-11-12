# -*- coding: utf-8 -*-
"""前端页面心跳 API（渲染进程崩溃检测 + 崩溃取证）"""
from typing import Optional

from fastapi import APIRouter, Depends, Request
from pydantic import BaseModel, Field

from app.dependencies import get_current_user, require_role
from app.models.user import User
from app.services import page_heartbeat as ph

router = APIRouter()


class BeatBody(BaseModel):
    session_id: str = Field(..., min_length=1, max_length=64)
    route: str = Field("", max_length=200)
    # 崩溃取证字段（都可缺省，老客户端不受影响）
    heap_mb: Optional[float] = Field(None, ge=0, le=1_000_000)   # JS 堆（MB）
    visibility: str = Field("", max_length=16)                   # visible / hidden
    gl_ctx: Optional[int] = Field(None, ge=0, le=10000)          # WebGL 上下文数
    probe: bool = Field(False, description="自动化探针会话（不计入崩溃巡检）")


@router.post("/system/page/heartbeat", summary="页面心跳（每 15s）")
async def heartbeat(body: BeatBody, request: Request, current_user: User = Depends(get_current_user)):
    ua = request.headers.get("user-agent", "")
    username = str(getattr(current_user, "username", "") or "")
    # UA 兜底：Playwright/无头浏览器即使忘了带 probe 标记也不计入崩溃（避免每日误报）
    probe = bool(body.probe) or "HeadlessChrome" in ua
    return {"ok": ph.beat(body.session_id, body.route, username, ua,
                          heap_mb=body.heap_mb, visibility=body.visibility,
                          gl_ctx=body.gl_ctx, probe=probe)}


@router.post("/system/page/leave", summary="页面正常离开标记")
async def leave(body: BeatBody, current_user: User = Depends(get_current_user)):
    return {"ok": ph.leave(body.session_id)}


@router.get("/system/page/suspects", summary="疑似崩溃页面（调试）")
async def suspects(current_user: User = Depends(require_role("admin"))):
    rows = ph.suspects()
    return {"items": rows, "count": len(rows)}
