"""
数据源管理 API（twin_datasources）
====================================
端点（**全部需登录鉴权** `get_current_user`，按归属隔离）：
  GET    /api/v1/datasources              列表（config 已脱敏）
  POST   /api/v1/datasources              新建（201）
  GET    /api/v1/datasources/{id}         详情（脱敏）
  PUT    /api/v1/datasources/{id}         更新（config 缺省/空 = 保留原配置与密钥）
  DELETE /api/v1/datasources/{id}         删除（204）
  POST   /api/v1/datasources/{id}/test    连接测试（不抛异常，用 ok/error 表达）

安全（S1-0，P0）
----------------
- config 落库前 Fernet 加密，返回前端前脱敏（密钥打码）。
- 非平台管理员仅能访问自己创建的数据源（越权一律 404，避免探测）。
"""
from typing import Optional

from fastapi import APIRouter, Depends, Query, status
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import get_current_user
from app.models.user import User
from app.schemas.datasource import (
    DatasourceCreate,
    DatasourceOut,
    DatasourceTestResult,
    DatasourceUpdate,
)
from app.services import datasource_service as svc

router = APIRouter(prefix="/datasources", tags=["数据源管理"])


@router.get("", response_model=list[DatasourceOut], summary="数据源列表（脱敏）")
async def list_datasources(
    type: Optional[str] = Query(default=None, description="按类型过滤：rest/ws/db/excel"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    rows = await svc.list_datasources(db, current_user, type_filter=type)
    return [svc.to_out(r) for r in rows]


@router.post(
    "",
    response_model=DatasourceOut,
    status_code=status.HTTP_201_CREATED,
    summary="新建数据源",
)
async def create_datasource(
    payload: DatasourceCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ds = await svc.create_datasource(db, current_user, payload)
    return svc.to_out(ds)


@router.get("/{ds_id}", response_model=DatasourceOut, summary="数据源详情（脱敏）")
async def get_datasource(
    ds_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ds = await svc.get_datasource(db, current_user, ds_id)
    return svc.to_out(ds)


@router.put("/{ds_id}", response_model=DatasourceOut, summary="更新数据源")
async def update_datasource(
    ds_id: str,
    payload: DatasourceUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    ds = await svc.update_datasource(db, current_user, ds_id, payload)
    return svc.to_out(ds)


@router.delete(
    "/{ds_id}", status_code=status.HTTP_204_NO_CONTENT, summary="删除数据源"
)
async def delete_datasource(
    ds_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    await svc.delete_datasource(db, current_user, ds_id)
    return None


@router.post(
    "/{ds_id}/test",
    response_model=DatasourceTestResult,
    summary="测试数据源连接",
)
async def test_datasource(
    ds_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    return await svc.test_datasource(db, current_user, ds_id)
