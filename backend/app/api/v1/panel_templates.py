"""
面板模板 CRUD（/api/v1/panel-templates）

用途：后台「面板管理」页签维护 2D 规范面板与 3D 世界展签的布局模板；
标注编辑器与运行时都从这里取模板，改模板不用重新标注模型。

端点：
- GET    /panel-templates                 列表（公开读；平台级 + 公共 + 本租户）
- GET    /panel-templates/{template_id}   单条
- POST   /panel-templates                 新建（editor/admin）
- PUT    /panel-templates/{template_id}   更新（editor/admin，带 version 乐观锁）
- DELETE /panel-templates/{template_id}   软删（editor/admin）
- POST   /panel-templates/sync-builtin    幂等补齐内置模板（admin）
"""
from __future__ import annotations

import logging
import uuid
from typing import Any, Optional

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field
from sqlalchemy import or_, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_db
from app.dependencies import get_optional_current_user, require_role
from app.models.panel_template import PanelTemplate
from app.models.user import User

logger = logging.getLogger(__name__)
router = APIRouter(prefix="/panel-templates", tags=["面板模板"])

# 与前端 panelKit/panel-kit.js 的注册表保持一致的内置模板；
# 前端仍是"区块怎么画"的实现方，这里只描述"哪些区块、什么顺序"。
BUILTIN_TEMPLATES: list[dict[str, Any]] = [
    {"id": "doc", "name": "文档式（默认）", "kind": "both", "skin": "glass", "sort": 10,
     "blocks": ["poster", "title", "subtitle", "divider", "voicebar", "chapters", "chapterBody", "links", "distance"],
     "data": {"size": [1.35, 1.0]}},
    {"id": "hero", "name": "大图海报式", "kind": "both", "skin": "gold", "sort": 20,
     "blocks": ["poster", "title", "subtitle", "text", "links", "voicebar", "distance"]},
    {"id": "media", "name": "视频优先", "kind": "both", "skin": "glass", "sort": 30,
     "blocks": ["video", "title", "subtitle", "divider", "voicebar", "chapters", "chapterBody", "distance"]},
    {"id": "placard", "name": "展签（贴墙）", "kind": "3d", "skin": "ink", "sort": 40,
     "blocks": ["title", "subtitle", "divider", "text", "voicebar", "distance"],
     "data": {"mount": "wall", "normal": [0, 0, 1], "offsetM": 0.22, "size": [1.4, 0.9]}},
    {"id": "minimal", "name": "极简", "kind": "both", "skin": "ink", "sort": 50,
     "blocks": ["title", "subtitle", "voicebar", "distance"]},
    # 本轮扩充的六套版式：差异在区块顺序与配重，不在配色；区块画法在前端 panel-kit.js。
    # data.size 是展板形状（米）：形状属于版式本身，交给运营在后台直接改，
    # 前端合并服务端模板时若这里为空会保留内置值 —— 两边都不能把对方的信息抹掉。
    {"id": "exhibit", "name": "图注展板（大图+参数）", "kind": "both", "skin": "ink", "sort": 60,
     "blocks": ["poster", "title", "subtitle", "divider", "kv", "text", "voicebar", "distance"],
     "data": {"size": [1.05, 1.5]}},
    {"id": "spec", "name": "参数表优先", "kind": "both", "skin": "glass", "sort": 70,
     "blocks": ["title", "subtitle", "kv", "divider", "text", "voicebar", "distance"],
     "data": {"size": [1.1, 0.85]}},
    {"id": "chronicle", "name": "年代时间轴", "kind": "both", "skin": "gold", "sort": 80,
     "blocks": ["title", "subtitle", "timeline", "divider", "text", "voicebar", "distance"],
     "data": {"size": [1.15, 0.95]}},
    {"id": "versus", "name": "双栏对比", "kind": "both", "skin": "glass", "sort": 90,
     "blocks": ["title", "subtitle", "compare", "divider", "tags", "distance"],
     "data": {"size": [1.5, 0.85]}},
    {"id": "strip", "name": "图集横条", "kind": "both", "skin": "gold", "sort": 100,
     "blocks": ["gallery", "title", "subtitle", "text", "tags", "voicebar", "distance"],
     "data": {"size": [1.6, 0.95]}},
    {"id": "digest", "name": "标签速览", "kind": "both", "skin": "ink", "sort": 110,
     "blocks": ["title", "tags", "text", "voicebar", "distance"],
     "data": {"size": [0.95, 0.6]}},
    # 借鉴顶尖面板语法补的三套：KPI 指标卡（Tremor/AntD Pro）、编辑双栏长文（杂志式）、步骤流程（Pro Steps）。
    {"id": "kpi", "name": "指标卡（KPI）", "kind": "both", "skin": "glass", "sort": 120,
     "blocks": ["title", "subtitle", "kpi", "divider", "text", "voicebar", "distance"],
     "data": {"size": [1.25, 0.78]}},
    {"id": "editorial", "name": "编辑双栏（长文）", "kind": "both", "skin": "ink", "sort": 130,
     "blocks": ["poster", "title", "subtitle", "divider", "text", "kv", "links", "voicebar", "distance"],
     "data": {"size": [1.0, 1.45]}},
    {"id": "steps", "name": "步骤流程（工艺/修缮）", "kind": "both", "skin": "gold", "sort": 140,
     "blocks": ["title", "subtitle", "steps", "divider", "voicebar", "distance"],
     "data": {"size": [1.15, 1.05]}},
]


class TemplateIn(BaseModel):
    id: Optional[str] = Field(default=None, max_length=64)
    name: str = Field(min_length=1, max_length=64)
    kind: str = Field(default="both")
    skin: str = Field(default="glass", max_length=16)
    blocks: list[str] = Field(default_factory=list)
    data: Optional[dict] = None
    isPublic: bool = True
    sortOrder: int = 0
    version: Optional[int] = None


def _envelope(rows: list[PanelTemplate]) -> dict:
    return {"success": True, "total": len(rows), "data": [r.to_payload() for r in rows]}


@router.get("")
async def list_templates(
    kind: Optional[str] = None,
    db: AsyncSession = Depends(get_db),
    user: Optional[User] = Depends(get_optional_current_user),
):
    """编辑器与运行时读取：平台级(tenant_id IS NULL) + 公共 + 本租户。"""
    stmt = select(PanelTemplate).where(PanelTemplate.deleted_at.is_(None))
    tenant = getattr(user, "tenant_id", None)
    scope = or_(PanelTemplate.tenant_id.is_(None), PanelTemplate.is_public.is_(True))
    if tenant:
        scope = or_(scope, PanelTemplate.tenant_id == tenant)
    stmt = stmt.where(scope)
    if kind:
        stmt = stmt.where(or_(PanelTemplate.kind == kind, PanelTemplate.kind == "both"))
    stmt = stmt.order_by(PanelTemplate.sort_order.asc(), PanelTemplate.id.asc())
    rows = list((await db.execute(stmt)).scalars().all())
    return _envelope(rows)


@router.get("/{template_id}")
async def get_template(template_id: str, db: AsyncSession = Depends(get_db)):
    row = await _fetch(db, template_id)
    return {"success": True, "data": row.to_payload()}


async def _fetch(db: AsyncSession, template_id: str) -> PanelTemplate:
    row = (await db.execute(
        select(PanelTemplate).where(
            PanelTemplate.template_id == template_id,
            PanelTemplate.deleted_at.is_(None),
        )
    )).scalar_one_or_none()
    if not row:
        raise HTTPException(status_code=404, detail="面板模板不存在")
    return row


@router.post("")
async def create_template(
    body: TemplateIn,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_role("admin", "editor")),
):
    if not body.blocks:
        raise HTTPException(status_code=400, detail="blocks 不能为空：模板至少要有一个区块")
    tid = (body.id or "").strip() or f"tpl_{uuid.uuid4().hex[:10]}"
    dup = (await db.execute(
        select(PanelTemplate).where(PanelTemplate.template_id == tid)
    )).scalar_one_or_none()
    if dup and dup.deleted_at is None:
        raise HTTPException(status_code=409, detail=f"template_id 已存在：{tid}")
    if dup:  # 同 id 已软删 → 复活并覆盖
        dup.deleted_at = None
        row = dup
    else:
        row = PanelTemplate(template_id=tid, tenant_id=getattr(user, "tenant_id", None), created_by=user.id)
        db.add(row)
    _apply(row, body, user)
    await db.commit()
    await db.refresh(row)
    return {"success": True, "data": row.to_payload()}


@router.put("/{template_id}")
async def update_template(
    template_id: str,
    body: TemplateIn,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_role("admin", "editor")),
):
    row = await _fetch(db, template_id)
    if body.version is not None and body.version != row.version:
        raise HTTPException(status_code=409, detail=f"版本冲突：服务端 {row.version}，提交 {body.version}，请刷新后重试")
    if not body.blocks:
        raise HTTPException(status_code=400, detail="blocks 不能为空：模板至少要有一个区块")
    _apply(row, body, user)
    row.version = (row.version or 1) + 1
    await db.commit()
    await db.refresh(row)
    return {"success": True, "data": row.to_payload()}


@router.delete("/{template_id}")
async def delete_template(
    template_id: str,
    db: AsyncSession = Depends(get_db),
    user: User = Depends(require_role("admin", "editor")),
):
    from datetime import datetime, timezone
    row = await _fetch(db, template_id)
    if row.is_builtin and getattr(user, "role", None) != "admin":
        raise HTTPException(status_code=403, detail="内置模板仅 admin 可停用")
    row.deleted_at = datetime.now(timezone.utc)
    await db.commit()
    return {"success": True}


def _apply(row: PanelTemplate, body: TemplateIn, user: User) -> None:
    row.name = body.name
    row.kind = body.kind if body.kind in ("2d", "3d", "both") else "both"
    row.skin = body.skin
    row.blocks = [str(b) for b in body.blocks]
    row.data = body.data or {}
    row.is_public = bool(body.isPublic)
    row.sort_order = int(body.sortOrder or 0)


async def seed_builtin_templates() -> dict:
    """启动期幂等补齐内置模板（对齐官方套件 seed 的做法：存在即对齐，不重复插入）。

    内置模板必须自动到位：否则新环境后台"面板管理"是空的、编辑器下拉没有可选项，
    而运营又还没登录点过同步按钮 —— 那会让整套卡片能力看起来是坏的。
    """
    from app.database import async_session_maker
    created, updated = [], []
    async with async_session_maker() as db:
        existing = {r.template_id: r for r in (await db.execute(select(PanelTemplate))).scalars().all()}
        for t in BUILTIN_TEMPLATES:
            row = existing.get(t["id"])
            if row is None:
                row = PanelTemplate(template_id=t["id"], tenant_id=None, created_by="system")
                db.add(row)
                created.append(t["id"])
            elif (
                list(row.blocks or []) != t["blocks"]
                or row.name != t["name"]
                # data 也是内置定义的一部分（mount/offsetM/size 决定展板形状与贴墙方式）：
                # 只比 blocks/name 会让补进去的 data 永远落不了库，运营端看到的还是旧形状。
                or (row.data or {}) != (t.get("data") or {})
            ):
                row.version = (row.version or 1) + 1
                updated.append(t["id"])
            else:
                continue  # 已一致，不动 version
            row.name = t["name"]
            row.kind = t["kind"]
            row.skin = t["skin"]
            row.blocks = t["blocks"]
            row.data = t.get("data") or {}
            row.is_public = True
            row.is_builtin = True
            row.sort_order = t["sort"]
            row.deleted_at = None
        await db.commit()
    return {"created": created, "updated": updated}


@router.post("/sync-builtin")
async def sync_builtin(user: User = Depends(require_role("admin"))):
    """手工触发内置模板对齐（启动期已自动做，这里给运维一个显式入口）。"""
    return {"success": True, **(await seed_builtin_templates())}
