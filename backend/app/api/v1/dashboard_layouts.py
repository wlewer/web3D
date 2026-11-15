"""
看板布局 API（dashboard_layouts）
==================================
  GET    /api/v1/dashboard-layouts                 布局列表（归属隔离）
  GET    /api/v1/dashboard-layouts/{template_id}   取指定模板布局（无则 404）
  PUT    /api/v1/dashboard-layouts/{template_id}   保存（upsert + 乐观锁 CAS）
  DELETE /api/v1/dashboard-layouts/{template_id}   删除（204）

安全（S1-0 铁律延续）
--------------------
- 全部 `get_current_user`：未登录一律 401。
- 归属隔离：非平台管理员仅能访问自己的布局；越权一律 404（不泄露存在性）。
- 乐观锁冲突返回 409（前端据此提示「已被他人更新」并重新拉取）。
"""
from fastapi import APIRouter, Depends, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import get_current_user
from app.models.user import User
from app.schemas.dashboard_layout import DashboardLayoutOut, DashboardLayoutSave
from app.services import dashboard_layout_service as svc

router = APIRouter(prefix="/dashboard-layouts", tags=["看板布局"])


@router.get("", response_model=list[DashboardLayoutOut], summary="布局列表")
async def list_layouts(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    rows = await svc.list_layouts(db, current_user)
    return [svc.to_out(r) for r in rows]


@router.get(
    "/{template_id}", response_model=DashboardLayoutOut, summary="取指定模板布局"
)
async def get_layout(
    template_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    row = await svc.get_layout(db, current_user, template_id)
    return svc.to_out(row)


@router.put(
    "/{template_id}", response_model=DashboardLayoutOut, summary="保存布局（upsert）"
)
async def save_layout(
    template_id: str,
    payload: DashboardLayoutSave,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    upsert 保存。带 `version` 时走 CAS（冲突 409）；不带则强制覆盖。
    """
    row = await svc.save_layout(db, current_user, template_id, payload)
    return svc.to_out(row)


@router.delete(
    "/{template_id}", status_code=status.HTTP_204_NO_CONTENT, summary="删除布局"
)
async def delete_layout(
    template_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    await svc.delete_layout(db, current_user, template_id)
    return None
