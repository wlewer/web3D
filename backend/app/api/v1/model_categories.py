"""模型类型字典 API（列表/新增/改名/排序/停用/删除）

- 读：GET /api/v1/model-categories（含使用数，默认只回 enabled，可 include_disabled）
- 写：POST/PUT/DELETE，要求 admin/editor
- 内置 13 类启动时幂等播种；内置不可删除（可改名/排序/停用）
- 删除前检查是否仍被模型使用（409 返回使用数），避免留下孤儿分类
"""
from __future__ import annotations

import uuid
from typing import Optional

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import require_role
from app.models.model import Model3D
from app.models.model_category import ModelCategoryDict
from app.models.user import User

router = APIRouter()

# 内置类型：code 与历史落库值保持一致（英文 key），label 为展示名
_BUILTIN = [
    ("character", "角色", 10),
    ("scene", "场景", 20),
    ("prop", "道具", 30),
    ("vehicle", "载具", 40),
    ("box", "盒子", 50),
    ("animation", "动画", 60),
    ("nature", "自然", 70),
    ("animal", "动物", 80),
    ("architecture", "建筑", 90),
    ("food", "食品", 100),
    ("industry", "工业", 110),
    ("art", "艺术", 120),
    ("other", "其他", 999),
]


async def ensure_seeded(db: AsyncSession) -> None:
    """幂等播种内置类型（缺哪条补哪条，不改用户已改过的 label/排序/启用状态）"""
    existing = {
        row[0] for row in (await db.execute(select(ModelCategoryDict.code))).all()
    }
    added = False
    for code, label, order in _BUILTIN:
        if code in existing:
            continue
        db.add(ModelCategoryDict(
            id=str(uuid.uuid4()), code=code, label=label,
            sort_order=order, enabled=True, is_builtin=True,
        ))
        added = True
    if added:
        await db.flush()


class CategoryCreate(BaseModel):
    label: str = Field(..., min_length=1, max_length=50)
    code: Optional[str] = Field(None, max_length=20)
    sort_order: Optional[int] = None


class CategoryUpdate(BaseModel):
    label: Optional[str] = Field(None, min_length=1, max_length=50)
    sort_order: Optional[int] = None
    enabled: Optional[bool] = None


def _row(r: ModelCategoryDict, usage: int = 0) -> dict:
    return {
        "id": r.id,
        "code": r.code,
        "label": r.label,
        "sortOrder": r.sort_order,
        "enabled": bool(r.enabled),
        "isBuiltin": bool(r.is_builtin),
        "usage": usage,
    }


@router.get("/model-categories")
async def list_model_categories(
    include_disabled: bool = Query(False, description="是否包含停用项（管理页用）"),
    db: AsyncSession = Depends(get_db),
):
    await ensure_seeded(db)
    await db.commit()

    stmt = select(ModelCategoryDict)
    if not include_disabled:
        stmt = stmt.where(ModelCategoryDict.enabled.is_(True))
    rows = (await db.execute(stmt.order_by(ModelCategoryDict.sort_order, ModelCategoryDict.label))).scalars().all()

    usage_rows = (await db.execute(
        select(Model3D.category, func.count()).group_by(Model3D.category)
    )).all()
    usage = {str(k): int(v) for k, v in usage_rows if k is not None}

    return {"data": [_row(r, usage.get(r.code, 0)) for r in rows]}


@router.post("/model-categories", status_code=status.HTTP_201_CREATED)
async def create_model_category(
    body: CategoryCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin", "editor")),
):
    await ensure_seeded(db)
    label = body.label.strip()
    code = (body.code or label).strip()
    if not label or not code:
        raise HTTPException(status_code=400, detail="类型名称不能为空")
    if len(code) > 20:
        raise HTTPException(status_code=400, detail="类型编码最长 20 个字符")

    dup = (await db.execute(select(ModelCategoryDict).where(ModelCategoryDict.code == code))).scalar_one_or_none()
    if dup:
        raise HTTPException(status_code=409, detail=f"类型「{code}」已存在")

    max_sort = (await db.execute(select(func.max(ModelCategoryDict.sort_order)))).scalar() or 0
    row = ModelCategoryDict(
        id=str(uuid.uuid4()), code=code, label=label,
        sort_order=body.sort_order if body.sort_order is not None else int(max_sort) + 10,
        enabled=True, is_builtin=False,
    )
    db.add(row)
    await db.commit()
    await db.refresh(row)
    return _row(row, 0)


@router.put("/model-categories/{cat_id}")
async def update_model_category(
    cat_id: str,
    body: CategoryUpdate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin", "editor")),
):
    row = (await db.execute(select(ModelCategoryDict).where(ModelCategoryDict.id == cat_id))).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="类型不存在")
    if body.label is not None:
        row.label = body.label.strip()
    if body.sort_order is not None:
        row.sort_order = body.sort_order
    if body.enabled is not None:
        row.enabled = body.enabled
    await db.commit()
    await db.refresh(row)
    return _row(row)


@router.delete("/model-categories/{cat_id}")
async def delete_model_category(
    cat_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(require_role("admin", "editor")),
):
    row = (await db.execute(select(ModelCategoryDict).where(ModelCategoryDict.id == cat_id))).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="类型不存在")
    if row.is_builtin:
        raise HTTPException(status_code=403, detail="内置类型不可删除，可改为停用")

    used = (await db.execute(
        select(func.count()).select_from(Model3D).where(Model3D.category == row.code)
    )).scalar() or 0
    if used:
        raise HTTPException(status_code=409, detail=f"仍有 {used} 个模型使用该类型，请先改类型或改为停用")

    await db.delete(row)
    await db.commit()
    return {"success": True}
