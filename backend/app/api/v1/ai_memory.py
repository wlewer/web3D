# -*- coding: utf-8 -*-
"""AI 会话记忆 API（后台「AI管理 → 会话记忆」）

  POST   /ai/conversations/sync            同步一条会话/消息（幂等；对话过程中调用，失败不阻塞）
  GET    /ai/conversations                 列表（标题模糊 + 分页）
  GET    /ai/conversations/{id}            详情（会话字段 + 消息记录）
  DELETE /ai/conversations/{id}            删除会话
  POST   /ai/conversations/batch-delete    批量删除
  POST   /ai/conversations/import          导入浏览器本地历史会话（幂等）
  GET    /ai/conversations/stats           概览
"""
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field

from app.dependencies import get_current_user, require_role
from app.models.user import User
from app.services import agent_memory as mem

router = APIRouter()


def _uid(user: User) -> str:
    return str(getattr(user, "username", "") or getattr(user, "id", "") or "")


class SyncMessage(BaseModel):
    id: str = Field(..., min_length=1, max_length=128)
    role: str = Field(..., pattern="^(user|assistant|tool)$")
    content: str = Field("", max_length=20000)
    tools: list[str] = Field(default_factory=list)
    source: str = Field("", max_length=16)
    created_at: str = Field("", max_length=32)


class SyncBody(BaseModel):
    conversation_id: str = Field(..., min_length=1, max_length=128)
    title: str = Field("", max_length=200)
    agent_id: str = Field("", max_length=128)
    summary: str = Field("", max_length=1000)
    meta: dict = Field(default_factory=dict)
    message: Optional[SyncMessage] = None


class BatchDeleteBody(BaseModel):
    ids: list[str] = Field(default_factory=list)


class ImportBody(BaseModel):
    items: list[dict] = Field(default_factory=list)


@router.post("/ai/conversations/sync", summary="同步会话/消息（幂等）")
async def sync_conversation(body: SyncBody, current_user: User = Depends(get_current_user)):
    try:
        # 越权保护：已有会话属于别人时拒绝写入（避免猜到会话 ID 篡改他人记忆）
        owner = mem.get_owner(body.conversation_id)
        if owner and owner != _uid(current_user):
            raise HTTPException(status_code=403, detail="该会话属于其他用户")
        mem.upsert_conversation(
            body.conversation_id, title=body.title, user_id=_uid(current_user),
            agent_id=body.agent_id, summary=body.summary, meta=body.meta,
        )
        added = False
        if body.message:
            added = mem.append_message(
                body.conversation_id, mid=body.message.id, role=body.message.role,
                content=body.message.content, tools=body.message.tools,
                source=body.message.source, created_at=body.message.created_at,
            )
        return {"ok": True, "added": added}
    except ValueError as e:
        raise HTTPException(status_code=422, detail=str(e))
    except RuntimeError as e:
        raise HTTPException(status_code=503, detail=str(e))


@router.get("/ai/conversations", summary="会话记忆列表（标题模糊 + 分页）")
async def list_conversations(
    title: str = "", page: int = Query(1, ge=1), page_size: int = Query(10, ge=1, le=100),
    current_user: User = Depends(require_role("admin")),
):
    return mem.list_conversations(title=title, page=page, page_size=page_size)


@router.get("/ai/conversations/stats", summary="会话记忆概览")
async def memory_stats(current_user: User = Depends(require_role("admin"))):
    return mem.stats()


@router.get("/ai/conversations/{cid}", summary="会话详情（含消息记录）")
async def get_conversation(
    cid: str, limit: int = Query(2000, ge=1, le=2000),
    current_user: User = Depends(require_role("admin")),
):
    data = mem.get_conversation(cid, limit=limit)
    if not data:
        raise HTTPException(status_code=404, detail="会话不存在")
    return data


@router.delete("/ai/conversations/{cid}", summary="删除会话")
async def delete_conversation(cid: str, current_user: User = Depends(require_role("admin"))):
    if not mem.delete_conversation(cid):
        raise HTTPException(status_code=404, detail="会话不存在")
    return {"ok": True, "id": cid}


@router.post("/ai/conversations/batch-delete", summary="批量删除会话")
async def batch_delete(body: BatchDeleteBody, current_user: User = Depends(require_role("admin"))):
    if not body.ids:
        raise HTTPException(status_code=422, detail="ids 不能为空")
    return {"ok": True, "deleted": mem.delete_many(body.ids)}


@router.post("/ai/conversations/import", summary="导入本地历史会话（幂等）")
async def import_conversations(body: ImportBody, current_user: User = Depends(require_role("admin"))):
    if not body.items:
        return {"conversations": 0, "messages": 0}
    if len(body.items) > 50:
        body.items = body.items[:50]
    return mem.import_conversations(body.items, user_id=_uid(current_user))
