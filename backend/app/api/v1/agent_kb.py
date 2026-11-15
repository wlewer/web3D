# -*- coding: utf-8 -*-
"""领域知识卡 API（智能体的 kb.search 工具后端）

  POST /api/v1/system/agent/knowledge/search   检索（q/limit）
  GET  /api/v1/system/agent/knowledge          列出全部卡片（管理/调试）
"""
from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel, Field

from app.dependencies import get_current_user, require_role
from app.models.user import User
from app.services import agent_growth as growth
from app.services import knowledge_cards as kb

router = APIRouter()


class KbQuery(BaseModel):
    q: str = Field(..., min_length=1, max_length=200)
    limit: int = 3


@router.post("/system/agent/knowledge/search", summary="检索知识卡 + 已验证经验（供智能体工具调用）")
async def search_knowledge(body: KbQuery, current_user: User = Depends(get_current_user)):
    limit = max(1, min(int(body.limit or 3), 10))
    cards = kb.search(body.q, limit)
    # ★ 自我成长：已验证经验与知识卡同库检索（未验证经验不参与，避免把猜测当事实）
    lessons = growth.search_lessons(body.q, max(1, limit // 2))
    merged = sorted(cards + lessons, key=lambda x: -float(x.get("score") or 0))[:limit]
    if not merged:
        growth.record_kb_miss(body.q)   # 记知识缺口，供"改进提案"发现库里没有的知识
    return {
        "q": body.q,
        "cards": merged,
        "count": len(merged),
        "lesson_hits": len(lessons),
        "hint": "回答时请引用 source；经验（type=lesson）是已验证的处置经验，可作事实引用；"
                "若无匹配，明确说明未查到，不要凭记忆作答。",
    }


@router.get("/system/agent/knowledge", summary="列出领域知识卡（admin）")
async def list_knowledge(current_user: User = Depends(require_role("admin"))):
    cards = kb.list_cards()
    return {"cards": cards, "count": len(cards)}
