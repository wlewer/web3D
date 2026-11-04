# -*- coding: utf-8 -*-
"""平台健康巡检 API（后台自动化能力）。

挂在 /api/v1/system 下，仅管理员可调用：
  GET  /health/registry       已注册的巡检项清单（含 scope/fixable/是否仅深度）
  GET  /health/checks         执行巡检（只读；deep=true 才跑 tsc 等慢检查）
  POST /health/fix            执行三类安全自修（必须 confirm=true；可 dry_run 预演）
  GET  /health/audit          读取 AUTO-MODE.md 审计尾部

所有逻辑在 app/services/platform_health.py（唯一真源），与
scripts/ops_health_check.py（cron 调用）共用同一套检查器/修复器/审计。
插件化：任何模块 `from app.services.platform_health import register_check` 即可注册自己的巡检项。
"""
from typing import Optional

from fastapi import APIRouter, Depends
from pydantic import BaseModel

from app.models.user import User
from app.dependencies import require_role
from app.services import platform_health as ph

router = APIRouter()


@router.get("/health/registry", summary="已注册的巡检项清单")
async def health_registry(current_user: User = Depends(require_role("admin"))):
    return {"checks": ph.registered(), "count": len(ph.registered())}


@router.get("/health/checks", summary="执行平台健康巡检（只读）")
async def health_checks(
    deep: bool = False,
    scope: Optional[str] = None,
    current_user: User = Depends(require_role("admin")),
):
    """只读巡检：不会修改任何东西。deep=true 才跑 tsc 等慢检查（约 1~2 分钟）。"""
    rep = await ph.run_checks(deep=deep, fix=False, scope=scope)
    return rep


class FixBody(BaseModel):
    confirm: bool = False
    dry_run: bool = True
    kinds: Optional[list] = None
    deep: bool = False


@router.post("/health/fix", summary="执行三类安全自修（需 confirm=true）")
async def health_fix(body: FixBody, current_user: User = Depends(require_role("admin"))):
    """安全自修：僵尸记录 / 终态不一致 / 服务掉线。

    安全约束（服务层统一实现，不因调用方而变）：
      · 必须 confirm=true 才真正动手；dry_run=true（默认）只预演；
      · 有 splat-transform 建造进程时，服务重启类修复一律跳过（只报告），
        避免打断几小时的 LOD/碰撞任务；
      · 每次决策（含预演）写入 AUTO-MODE.md 审计。
    """
    if not body.confirm:
        return {"success": False, "message": "需要 confirm=true 才执行自修（可先用 dry_run=true 预演）"}
    rep = await ph.run_checks(deep=body.deep, fix=not body.dry_run, kinds=body.kinds)
    rep["success"] = True
    return rep


@router.get("/health/audit", summary="读取自动决策审计（AUTO-MODE.md 尾部）")
async def health_audit(lines: int = 80, current_user: User = Depends(require_role("admin"))):
    n = max(1, min(int(lines or 80), 500))
    return {"lines": ph.audit_tail(n)}
