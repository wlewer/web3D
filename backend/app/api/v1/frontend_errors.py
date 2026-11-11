# -*- coding: utf-8 -*-
"""前端运行时异常上报与查询（总控台"全局感知"的最小通道）

路由（挂 /api/v1）：
  POST /system/errors/report        前端上报（可匿名；带 token 时记录 user_id）
  GET  /system/errors               列表（admin，按时间/类型/状态过滤）
  GET  /system/errors/stats         概览（admin）
  POST /system/errors/{fp}/status   标记 已解决/静默（admin）

约束：
  · 上报接口**永不 500**：任何内部异常都返回 200 + accepted=0（前端不允许因采集而报错）；
  · 只存摘要（脱敏+截断），不存 DOM/请求体全文；
  · 单批 ≤20 条，指纹归并 + 10s 节流，避免错误风暴把库撑爆。
"""
from typing import List, Optional

from fastapi import APIRouter, Depends, HTTPException, Request
from pydantic import BaseModel, Field

from app.dependencies import get_optional_current_user, require_role
from app.models.user import User
from app.services import frontend_errors as fe

router = APIRouter()


class ErrItem(BaseModel):
    kind: str = Field("error", description="error | unhandledrejection | resource | api")
    message: str = Field("", max_length=2000)
    stack: Optional[str] = Field(None, max_length=8000)
    route: Optional[str] = Field(None, max_length=500, description="页面路由或 URL")
    component: Optional[str] = Field(None, max_length=200)


class ErrReportIn(BaseModel):
    items: List[ErrItem] = Field(default_factory=list)


@router.post("/system/errors/report", summary="前端运行时异常上报（可匿名，永不 500）")
async def report_errors(
    body: ErrReportIn,
    request: Request,
    current_user: Optional[User] = Depends(get_optional_current_user),
):
    try:
        # 匿名通道限流：按来源 IP 双窗口（请求数 + 新增指纹数）。超限直接 429，
        # 不写库——避免"每条消息不重样"把 5000 条上限挤满、真实事件被淘汰。
        xff = (request.headers.get("x-forwarded-for") or "").split(",")[0].strip()
        ip = xff or (request.client.host if request.client else "-")
        # 按"本批条数"作为新增指纹的最坏情况预检：宁严勿宽（合法客户端每批只有几条）
        if not fe.rate_allow(ip, len(body.items), trusted=bool(current_user)):
            return {"ok": True, "accepted": 0, "merged": 0, "rejected": 0, "throttled": True}
        ua = (request.headers.get("user-agent") or "")[:200]
        result = fe.report(
            [it.model_dump() for it in body.items],
            user_id=(str(current_user.id) if current_user else None),
            ua=ua,
        )
        return {"ok": True, **result}
    except Exception:  # noqa: BLE001 —— 采集失败绝不能把错误抛回前端
        return {"ok": True, "accepted": 0, "merged": 0, "rejected": 0}


@router.get("/system/errors", summary="前端异常列表（admin）")
async def list_errors(
    hours: int = 72,
    kind: Optional[str] = None,
    status: Optional[str] = None,
    limit: int = 100,
    current_user: User = Depends(require_role("admin")),
):
    items = fe.list_errors(hours=hours, kind=kind, status=status, limit=limit)
    return {"items": items, "count": len(items), "hours": hours}


@router.get("/system/errors/stats", summary="前端异常概览（admin）")
async def error_stats(hours: int = 24, current_user: User = Depends(require_role("admin"))):
    return fe.stats(hours=hours)


@router.post("/system/errors/{fp}/status", summary="标记异常状态：open/resolved/silenced（admin）")
async def set_error_status(fp: str, status: str, current_user: User = Depends(require_role("admin"))):
    if status not in ("open", "resolved", "silenced"):
        raise HTTPException(status_code=400, detail="status 只能是 open/resolved/silenced")
    ok = fe.set_status(fp, status)
    if not ok:
        raise HTTPException(status_code=404, detail="未找到该指纹")
    return {"ok": True, "fingerprint": fp, "status": status}


@router.post("/system/errors/__selftest", summary="自检：故意抛异常/造任务异常，验证采集链路（admin）")
async def _selftest_raise(mode: str = "", current_user: User = Depends(require_role("admin"))):
    """给"总控台是否真能兜住后端异常"提供一个可复现的探针。

    这**不是**调试后门：只由 admin 调用、不返回任何内部数据；用途是验收/巡检时
    端到端验证 中间件/事件循环钩子 → 指纹归并 → 台账/页面 是否真的生效。
    - 默认：直接抛未捕获异常（预期返回 500）
    - mode=task：起一个"没人 await"的后台任务并让它炸掉（预期 202，稍后进异常表）
    """
    if mode == "noise":
        # 模拟"客户端已断开"：这类异常不应进异常表（应回 499 且不落库）
        raise RuntimeError("No response returned.")
    if mode == "task":
        import asyncio as _aio

        async def _boom_later():
            await _aio.sleep(0.05)
            raise RuntimeError("SELFTEST: 无人 await 的后台任务异常")

        _aio.create_task(_boom_later())   # 故意不 await、不留引用
        return {"ok": True, "mode": "task", "note": "异常将在稍后由 asyncio 钩子采集"}
    raise RuntimeError("SELFTEST: 后端未捕获异常采集链路自检")
