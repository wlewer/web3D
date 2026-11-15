"""
看板布局服务（dashboard_layouts）
===================================
职责：布局的读取 / 保存（upsert + 乐观锁）/ 列表 / 删除，全部带**归属隔离**。

关键纪律
--------
- **归属单一真源**：`_scoped()` 与 `datasource_service` 同语义（平台管理员=role admin 且
  tenant_id 为空 → 全可见；其余仅 `created_by == 自己`）。
- **乐观锁（CAS）**：请求带 `version` 且与库中不一致 → 409（防并发保存互相覆盖）；
  请求不带 `version` → 强制覆盖（前端首次保存 / 用户明确覆盖时）。
- **越权一律 404**：不区分「不存在」与「无权」，避免探测。
- **不存密钥**：区块里只允许数据源引用，敏感配置仍在 `twin_datasources.config_enc`。
"""
from __future__ import annotations

import json
from typing import Optional

from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.dashboard_layout import DashboardLayout
from app.models.user import User
from app.schemas.dashboard_layout import MAX_BLOCKS_JSON_CHARS, DashboardLayoutSave


def _scoped(stmt, user: User):
    """
    归属隔离：**一律**限定 `created_by == 当前用户`（与 datasource_service 语义一致）。

    ★ P0-A4 修复：原先对「平台管理员」放行（返回未过滤 stmt）→
    `get_layout().first()` 可能取到**他人**的布局行，管理员保存时用他人的 `version`
    做 CAS 并**直接覆盖他人布局**（并发时还会撞唯一索引）。
    布局是「每人一份」的资源，无需管理员跨用户改写；管理用途应走独立只读端点。
    """
    return stmt.where(DashboardLayout.created_by == getattr(user, "id", None))


def _load_blocks(row: DashboardLayout) -> list[dict]:
    """blocks_json → list（损坏/非数组时返回空表，不抛异常，保证前端不白屏）。"""
    try:
        data = json.loads(row.blocks_json or "[]")
    except Exception:  # noqa: BLE001
        return []
    return data if isinstance(data, list) else []


def to_out(row: DashboardLayout) -> dict:
    """ORM → 响应 dict（snake_case）。"""
    return {
        "id": row.id,
        "template_id": row.template_id,
        "name": row.name,
        "blocks": _load_blocks(row),
        "version": int(row.version or 1),
        "created_at": row.created_at.isoformat() if row.created_at else None,
        "updated_at": row.updated_at.isoformat() if row.updated_at else None,
    }


async def list_layouts(db: AsyncSession, user: User) -> list[DashboardLayout]:
    stmt = _scoped(
        select(DashboardLayout).order_by(DashboardLayout.updated_at.desc()), user
    )
    res = await db.execute(stmt)
    return list(res.scalars().all())


async def get_layout(
    db: AsyncSession, user: User, template_id: str, *, required: bool = True
) -> Optional[DashboardLayout]:
    """按模板取布局（带归属校验）。required=False 时不存在返回 None（供 upsert 复用）。"""
    stmt = _scoped(
        select(DashboardLayout).where(DashboardLayout.template_id == template_id), user
    )
    res = await db.execute(stmt)
    row = res.scalars().first()
    if row is None and required:
        raise HTTPException(status_code=404, detail="布局不存在")
    return row


async def save_layout(
    db: AsyncSession, user: User, template_id: str, payload: DashboardLayoutSave
) -> DashboardLayout:
    """upsert：不存在则新建（version=1），存在则按 CAS 更新（version+1）。"""
    blocks_json = json.dumps(payload.blocks or [], ensure_ascii=False)
    if len(blocks_json) > MAX_BLOCKS_JSON_CHARS:
        raise HTTPException(
            status_code=413,
            detail=f"布局过大（{len(blocks_json)} 字符，上限 {MAX_BLOCKS_JSON_CHARS}）",
        )

    row = await get_layout(db, user, template_id, required=False)
    if row is None:
        row = DashboardLayout(
            tenant_id=getattr(user, "tenant_id", None),
            created_by=getattr(user, "id", None),
            template_id=template_id,
            name=payload.name,
            blocks_json=blocks_json,
            version=1,
        )
        db.add(row)
    else:
        # ★ 乐观锁：请求带 version 且不匹配 → 409（防并发覆盖）
        if payload.version is not None and int(payload.version) != int(row.version or 1):
            raise HTTPException(
                status_code=409,
                detail=f"布局已被他人更新（当前版本 {row.version}，你基于 {payload.version}）",
            )
        row.blocks_json = blocks_json
        if payload.name is not None:
            row.name = payload.name
        row.version = int(row.version or 1) + 1

    try:
        await db.commit()
    except IntegrityError:
        # ★ P0-A2：同一用户同 template_id **并发首次保存**时，两个请求都会
        #   `get_layout → None` 并各自 `add`，后提交者撞唯一索引
        #   `ix_dashboard_layout_owner_template` → 未捕获会返回 500。
        #   这里回滚并转为 409（乐观锁语义），前端提示「重新载入后再保存」。
        await db.rollback()
        raise HTTPException(
            status_code=409,
            detail="布局刚被并发创建，请重新载入后再保存",
        ) from None
    await db.refresh(row)
    return row


async def delete_layout(db: AsyncSession, user: User, template_id: str) -> None:
    row = await get_layout(db, user, template_id)
    assert row is not None  # required=True 已保证
    await db.delete(row)
    await db.commit()
