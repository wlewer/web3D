# -*- coding: utf-8 -*-
"""开源技术雷达 API（仪表盘快捷查看 3D/4D 前沿仓库）

  GET  /system/tech-radar           列表（category / min_stars / limit）
  GET  /system/tech-radar/stats     统计（分类数量、上次抓取、错误、剩余配额）
  POST /system/tech-radar/refresh   抓取/刷新（admin；默认每 3 天一次，手动刷新 30 分钟冷却，
                                    被 GitHub 限流后自动退避 60 分钟）
"""
import asyncio

from fastapi import APIRouter, Depends, Query

from app.dependencies import get_current_user, require_role
from app.models.user import User
from app.services import tech_radar

router = APIRouter()


@router.get("/system/tech-radar", summary="技术雷达：列表（星标过滤，默认 ≥1 万）")
async def list_radar(
    category: str = Query("", description="分类：image3d/video3d/fourd/gaussian/nerf/dependencies"),
    # ★ 这里不做 1 万★过滤：门槛在抓取时按分类决定（视频/4D 属早期方向，星标普遍偏低），
    #   列表默认全部返回，需要过滤的调用方自己传 min_stars。
    min_stars: int = Query(0, ge=0, le=1000000),
    limit: int = Query(60, ge=1, le=200),
    current_user: User = Depends(get_current_user),
):
    items = tech_radar.list_repos(category=category, min_stars=min_stars, limit=limit)
    return {"items": items, "count": len(items), "stats": tech_radar.stats()}


@router.get("/system/tech-radar/history", summary="技术雷达：单仓库历史快照（旧→新）")
async def radar_history(
    repo: str = Query(..., description="owner/name"),
    limit: int = Query(120, ge=1, le=365),
    current_user: User = Depends(get_current_user),
):
    items = tech_radar.history(repo, limit)
    return {"repo": repo, "items": items, "count": len(items)}


@router.get("/system/tech-radar/stats", summary="技术雷达：统计")
async def radar_stats(current_user: User = Depends(get_current_user)):
    return tech_radar.stats()


@router.post("/system/tech-radar/refresh", summary="技术雷达：从 GitHub 抓取/刷新（admin）")
async def refresh_radar(
    force: bool = Query(True, description="false 时复用 3 天内的抓取结果；true 也受 30 分钟冷却与限流退避约束"),
    min_stars: int = Query(10000, ge=0, le=1000000),
    current_user: User = Depends(require_role("admin")),
):
    # 网络抓取（串行 + 间隔）放到线程池，避免阻塞事件循环
    result = await asyncio.to_thread(tech_radar.refresh, min_stars, force)
    return result
