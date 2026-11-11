"""
展厅场景服务（scenes / scene_instances / scene_annotations）
============================================================

职责：场景的列表 / 新建 / 读取 / 整集保存 / 软删 / 发布 / manifest 导出。

关键纪律
--------
- **租户隔离**：所有读写限定 `tenant_id == 当前用户 tenant_id`（平台管理员为 NULL）。
  场景是「团队资产」（多人协作编排、前台匿名消费），与 dashboard_layouts 的
  「每人一份」不同，故按租户而非 created_by 隔离；created_by 仅作审计。
- **越权一律 404**：不区分「不存在」与「无权」，避免探测存在性。
- **乐观锁（CAS）**：请求带 `version` 且与库中不一致 → 409。
- **权威载荷 = instance.data JSON**；`scene_annotations` 表是 **write-through 派生索引**
  （保存时整体重建），服务跨场景统计与前台轻查询。★ 读取一律以 data JSON 为准，
  绝不双源合并——避免「同物异名」式的字段漂移。
- **整集 diff（不重载模型）**：实例按 `instance_id` 匹配 upsert，缺失者删除。
  前端每次保存整份文档，服务端只落差异行，保证并发安全且不产生重复历史行。
"""
from __future__ import annotations

import secrets
from datetime import datetime, timedelta, timezone
from typing import Any, Dict, List, Optional

from fastapi import HTTPException
from loguru import logger
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.datasource import TwinDatasource
from app.models.scene import Scene, SceneAnnotation, SceneInstance
from app.models.user import User
from app.schemas.scene import SceneCreate, SceneSave
from app.services.dashboard_frame_service import build_frame, fallback_raw, fetch_raw, resolve_json_path
from app.services.metric_series_service import append_points, query_series
from app.services.scene_manifest import build_manifest, validate_for_publish

DEFAULT_CRUISE = {"enabled": False, "intervalMs": 4000}
# 单场景实例上限（防超大载荷拖垮渲染与保存；展厅场景远超不了这个量级）
MAX_INSTANCES = 300

# ★ 巡航数据校验（2026-10-01 质量加固）：服务端不信任前端 cruise 载荷，补前端
#   checkCruiseTrackHealth 之外的硬约束——限航点数、钳坐标域、去重相邻重合点；
#   非法结构回退 None（前端编辑器会提示作者修）。非 path 模式（如 orbit）无 waypoints 原样放行。
MAX_CRUISE_WAYPOINTS = 200
_COORD_LIMIT = 1e5


def _is_coord_triple(v) -> bool:
    if not isinstance(v, (list, tuple)) or len(v) != 3:
        return False
    import math
    return all(isinstance(x, (int, float)) and math.isfinite(x) for x in v)


def sanitize_cruise(cruise):
    if not isinstance(cruise, dict):
        return None
    wps = cruise.get("waypoints")
    if not isinstance(wps, list):
        return cruise  # 非 path 模式无航点，原样放行
    clean: list = []
    prev = None
    for w in wps:
        if not isinstance(w, dict):
            continue
        pos = w.get("position")
        tgt = w.get("target")
        if not _is_coord_triple(pos) or not _is_coord_triple(tgt):
            continue
        pos = [max(-_COORD_LIMIT, min(_COORD_LIMIT, float(x))) for x in pos]
        tgt = [max(-_COORD_LIMIT, min(_COORD_LIMIT, float(x))) for x in tgt]
        if prev is not None:
            d2 = sum((a - b) ** 2 for a, b in zip(pos, prev))
            if d2 < 1e-8:  # 相邻重合点去重
                continue
        prev = pos
        item = dict(w)
        item["position"] = pos
        item["target"] = tgt
        clean.append(item)
    if len(clean) > MAX_CRUISE_WAYPOINTS:
        clean = clean[:MAX_CRUISE_WAYPOINTS]
    if not clean:
        return None
    out = dict(cruise)
    out["waypoints"] = clean
    return out



def _scoped(stmt, user: User):
    """租户隔离：平台管理员（tenant_id 为空）只见平台级场景，租户用户只见本租户。"""
    return stmt.where(Scene.tenant_id == getattr(user, "tenant_id", None))


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: Any) -> Optional[str]:
    return value.isoformat() if value else None


def _num(value: Any, fallback: Optional[float] = None) -> Optional[float]:
    """宽松转 float：脏数据（字符串/None/NaN 输入）不抛异常，回落 fallback。"""
    if value is None or value == "":
        return fallback
    try:
        out = float(value)
    except (TypeError, ValueError):
        return fallback
    return out if out == out else fallback  # 过滤 NaN


# ==========================================================================
# 读取
# ==========================================================================
async def list_scenes(db: AsyncSession, user: User) -> List[Dict[str, Any]]:
    """场景列表（含实例数与热点数），按最近更新排序。"""
    inst_agg = (
        select(SceneInstance.scene_id, func.count().label("n"))
        .group_by(SceneInstance.scene_id)
        .subquery()
    )
    hot_agg = (
        select(SceneAnnotation.scene_id, func.count().label("n"))
        .where(
            SceneAnnotation.kind == "hotspot",
            SceneAnnotation.deleted_at.is_(None),
        )
        .group_by(SceneAnnotation.scene_id)
        .subquery()
    )
    stmt = (
        select(
            Scene,
            func.coalesce(inst_agg.c.n, 0).label("instance_count"),
            func.coalesce(hot_agg.c.n, 0).label("hotspot_count"),
        )
        .outerjoin(inst_agg, inst_agg.c.scene_id == Scene.id)
        .outerjoin(hot_agg, hot_agg.c.scene_id == Scene.id)
        .where(Scene.deleted_at.is_(None))
        .order_by(Scene.updated_at.desc())
    )
    res = await db.execute(_scoped(stmt, user))
    return [
        {
            "id": row.Scene.id,
            "name": row.Scene.name,
            "slug": row.Scene.slug,
            "status": row.Scene.status,
            "version": int(row.Scene.version or 1),
            "coverUrl": row.Scene.cover_url,
            "roomModelId": row.Scene.room_model_id,
            "instanceCount": int(row.instance_count or 0),
            "hotspotCount": int(row.hotspot_count or 0),
            "updatedAt": _iso(row.Scene.updated_at),
            "createdAt": _iso(row.Scene.created_at),
        }
        for row in res.all()
    ]


async def list_published_public(db: AsyncSession) -> List[Dict[str, Any]]:
    """公开的已发布场景列表（前台「空间展厅」入口，匿名可读）。

    封面取值优先级：cover_url > URL 型商品海报 > 底模缩略图。
    ★ 列表页**不背 base64**：data: 海报体积可达数 MB，只接受 URL 型封面，
      base64 海报留给详情 manifest（点进单个展厅才拉）。
    统计直接读发布快照 stats——与前台实际呈现严格一致，草稿不算数。
    """
    stmt = (
        select(Scene)
        .where(Scene.status == "published", Scene.deleted_at.is_(None))
        .order_by(Scene.published_at.desc().nullslast(), Scene.updated_at.desc())
    )
    res = await db.execute(stmt)
    out: List[Dict[str, Any]] = []
    for s in res.scalars():
        manifest = s.published_manifest or {}
        stats = manifest.get("stats") or {}
        room = manifest.get("room") or {}
        cover = s.cover_url
        if not cover:
            for p in manifest.get("products") or []:
                pi = p.get("posterImage") or ""
                if pi.startswith("/") or pi.startswith("http"):
                    cover = pi
                    break
        if not cover:
            cover = (room.get("model") or {}).get("thumbnail")
        out.append({
            "id": s.id,
            "slug": s.slug,
            "name": s.name,
            "coverUrl": cover,
            "productCount": int(stats.get("productCount") or 0),
            "hotspotCount": int(stats.get("hotspotCount") or 0),
            "publishedAt": _iso(s.published_at),
            "updatedAt": _iso(s.updated_at),
        })
    return out


async def get_scene(
    db: AsyncSession, user: User, scene_id: str, *, required: bool = True
) -> Optional[Scene]:
    """按 id 取场景（带租户校验）。required=False 时不存在返回 None。"""
    stmt = _scoped(
        select(Scene).where(Scene.id == scene_id, Scene.deleted_at.is_(None)), user
    )
    res = await db.execute(stmt)
    scene = res.scalars().first()
    if scene is None and required:
        raise HTTPException(status_code=404, detail="场景不存在或无权访问")
    return scene


async def load_instances(db: AsyncSession, scene_id: str) -> List[SceneInstance]:
    stmt = (
        select(SceneInstance)
        .where(SceneInstance.scene_id == scene_id)
        .order_by(SceneInstance.sort_order.asc(), SceneInstance.id.asc())
    )
    res = await db.execute(stmt)
    return list(res.scalars().all())


def to_document(scene: Scene, rows: List[SceneInstance]) -> Dict[str, Any]:
    """ORM → 前端 SceneDocument（camelCase）。以 data JSON 为权威，键列兜正关键字段。"""
    instances: List[Dict[str, Any]] = []
    for row in rows:
        item = dict(row.data or {}) if isinstance(row.data, dict) else {}
        # 键列兜正：防 data 与列漂移（编辑历史/导入数据可能不一致）
        item["instanceId"] = row.instance_id
        if not item.get("alias"):
            item["alias"] = row.alias or ""
        transform = dict(item.get("transform") or {})
        transform.setdefault("position", [row.pos_x or 0.0, row.pos_y or 0.0, row.pos_z or 0.0])
        # ★ v2 旋转契约：rotation（欧拉 XYZ·度）为权威；旧数据仅存 rotationY 时派生 [0, ry, 0]
        legacy_ry = float(transform.get("rotationY") or row.rotation_y or 0.0)
        rot = transform.get("rotation")
        if not (isinstance(rot, (list, tuple)) and len(rot) >= 3):
            rot = [0.0, legacy_ry, 0.0]
        transform["rotation"] = [float(rot[0] or 0.0), float(rot[1] or 0.0), float(rot[2] or 0.0)]
        transform.pop("rotationY", None)  # 单轴旧键已废弃，统一收敛到 rotation
        transform.setdefault("scale", row.scale if row.scale is not None else 1.0)
        item["transform"] = transform
        item.setdefault("fit", {})
        item.setdefault("hotspot", None)
        item.setdefault("notes", [])
        item.setdefault("info", {})
        item.setdefault("model", {})
        instances.append(item)

    return {
        "id": scene.id,
        "name": scene.name,
        "slug": scene.slug,
        "status": scene.status,
        "version": int(scene.version or 1),
        "updatedAt": _iso(scene.updated_at),
        "createdAt": _iso(scene.created_at),
        "publishedAt": _iso(scene.published_at),
        "coverUrl": scene.cover_url,
        "room": scene.room or None,
        "cruise": scene.cruise or dict(DEFAULT_CRUISE),
        "instances": instances,
        # 数据面板（场景级权威载荷；None 归一为 []，前端 types.ts 同口径）
        "panels": scene.panels or [],
        # ★ 语音导览总开关（P1）：scenes.data 是既有「预留扩展」JSON 列（零迁移），
        #   必须随文档**回读**，否则编辑器里的开关刷新即被重置。缺省 None = 开启。
        "data": scene.data or None,
        # ★ 看板剔除阈值（2026-11-07）：从 data.panel.cullM 回读为**顶层字段**，
        #   与前端 SceneDocument.panelCullM 契约对齐；缺省 None → 前端按 30 兜底。
        #   没有这一行，编辑器里的"剔除距离"输入框刷新即空 —— 与它当年不进清单是同一族病。
        "panelCullM": (
            (scene.data.get("panel") or {}).get("cullM")
            if isinstance(scene.data, dict) and isinstance(scene.data.get("panel"), dict)
            else None
        ),
    }


async def get_document(db: AsyncSession, user: User, scene_id: str) -> Dict[str, Any]:
    scene = await get_scene(db, user, scene_id)
    assert scene is not None
    rows = await load_instances(db, scene_id)
    return to_document(scene, rows)


# ==========================================================================
# 写入
# ==========================================================================
async def create_scene(db: AsyncSession, user: User, payload: SceneCreate) -> Dict[str, Any]:
    scene = Scene(
        name=(payload.name or "未命名展厅")[:128],
        slug=payload.slug,
        status="draft",
        version=1,
        room=payload.room,
        room_model_id=((payload.room or {}).get("model") or {}).get("modelId"),
        cruise=sanitize_cruise(payload.cruise) or dict(DEFAULT_CRUISE),
        tenant_id=getattr(user, "tenant_id", None),
        created_by=getattr(user, "id", None),
    )
    db.add(scene)
    await db.commit()
    await db.refresh(scene)
    return to_document(scene, [])


def _safe_anchor(anchor) -> tuple:
    """锚点解析容错（S2-3 前后端口径对齐）：非法值一律回退世界原点并告警，绝不让保存 500。

    旧实现裸 float()，锚点脏值（非数字串/长度不足）直接 ValueError ⇒ 保存整单 500，
    而前端体检不查 hotspot.anchor ⇒「体检全绿但保存失败」。
    权威数据在 instance.data（原样透传），这里只是派生索引——索引可回退重建，保存链路不能中断。
    判据 _is_coord_triple 与前端 checkSceneHealth 同口径（三个有限数）。
    """
    if _is_coord_triple(anchor):
        return float(anchor[0]), float(anchor[1]), float(anchor[2])
    logger.warning(f"[ScenesAPI] 锚点非法，派生索引回退世界原点: {anchor!r}")
    return 0.0, 0.0, 0.0


def _derive_annotations(scene_id: str, instances: List[Dict[str, Any]]) -> List[SceneAnnotation]:
    """从实例载荷派生标注索引行（hotspot + note）。★ 派生索引，权威在 instance.data。"""
    rows: List[SceneAnnotation] = []
    for order, item in enumerate(instances):
        instance_id = str(item.get("instanceId") or "")
        model = item.get("model") or {}
        model_id = model.get("modelId")
        hotspot = item.get("hotspot")
        if hotspot:
            anchor_x, anchor_y, anchor_z = _safe_anchor(hotspot.get("anchor"))
            rows.append(SceneAnnotation(
                annotation_id=f"hotspot:{instance_id}",
                scene_id=scene_id,
                instance_id=instance_id,
                model_id=model_id,
                kind="hotspot",
                seq=int(hotspot.get("seq") or order + 1),
                anchor_x=anchor_x, anchor_y=anchor_y, anchor_z=anchor_z,
                offset_along=hotspot.get("offsetAlong"),
            ))
        for note in item.get("notes") or []:
            anchor_x, anchor_y, anchor_z = _safe_anchor(note.get("anchor"))
            rows.append(SceneAnnotation(
                annotation_id=str(note.get("id") or f"note:{instance_id}:{len(rows)}"),
                scene_id=scene_id,
                instance_id=instance_id,
                model_id=model_id,
                kind="note",
                seq=order + 1,
                title=(note.get("title") or "标注")[:128],
                anchor_x=anchor_x, anchor_y=anchor_y, anchor_z=anchor_z,
            ))
    return rows


async def save_scene(
    db: AsyncSession, user: User, scene_id: str, payload: SceneSave
) -> Dict[str, Any]:
    """整集保存：场景字段 + 实例 diff upsert + 标注索引重建（同事务）。"""
    scene = await get_scene(db, user, scene_id)
    assert scene is not None

    # —— 乐观锁 ——
    if payload.version is not None and int(payload.version) != int(scene.version or 1):
        raise HTTPException(
            status_code=409,
            detail=f"场景已被他人更新（服务端 v{scene.version}，你基于 v{payload.version}）。请重新载入后再保存。",
        )

    instances = payload.instances or []
    if len(instances) > MAX_INSTANCES:
        raise HTTPException(status_code=413, detail=f"实例过多（{len(instances)}，上限 {MAX_INSTANCES}）")

    # —— 场景级字段 ——
    if payload.name is not None:
        scene.name = payload.name[:128]
    if payload.slug is not None:
        scene.slug = payload.slug
    if payload.status is not None and payload.status in ("draft", "published", "archived"):
        scene.status = payload.status
    if payload.coverUrl is not None:
        scene.cover_url = payload.coverUrl
    if payload.cruise is not None:
        scene.cruise = sanitize_cruise(payload.cruise)
    if payload.panels is not None:
        # 数据面板整集覆盖（与 cruise 同范式）；上限与合法性在发布派生时再收敛
        scene.panels = payload.panels[:12] if isinstance(payload.panels, list) else None
    if payload.data is not None:
        scene.data = payload.data
    # ★ 看板剔除阈值落库（2026-11-07 修案）：真源是 `scenes.data.panel.cullM`（零迁移），
    #   但前端契约保持顶层 `panelCullM`（与 SceneDocument 同名字段）。
    #   两个入口都写同一格：只 PUT data 的调用方与只 PUT panelCullM 的调用方不会分叉。
    #   ★ 必须**整体换新引用**：JSON 列原地改 key 不会被 SQLAlchemy 脏标记捕获，
    #     症状是"保存返回 200 但库里没变"——本仓在 JSON 浅拷贝上已经栽过不止一次。
    if payload.panelCullM is not None:
        try:
            cull = max(0.0, min(500.0, float(payload.panelCullM)))
        except (TypeError, ValueError):
            cull = None
        if cull is not None:
            data = dict(scene.data) if isinstance(scene.data, dict) else {}
            panel = dict(data.get("panel")) if isinstance(data.get("panel"), dict) else {}
            panel["cullM"] = cull
            data["panel"] = panel
            scene.data = data
    # room 支持三态：未传=保持原值 / 传对象=设置 / 传 null=移除房间底模
    # （Pydantic 无法用 `is not None` 区分「未传」与「传 null」，故查 model_fields_set）
    if "room" in payload.model_fields_set:
        scene.room = payload.room
        scene.room_model_id = ((payload.room or {}).get("model") or {}).get("modelId")

    # —— 实例 diff upsert（按 instance_id 匹配）——
    existing_rows = await load_instances(db, scene_id)
    existing: Dict[str, SceneInstance] = {r.instance_id: r for r in existing_rows}
    keep: set[str] = set()

    for order, item in enumerate(instances):
        instance_id = str(item.get("instanceId") or "").strip()
        if not instance_id:
            continue  # 无业务主键的脏数据直接跳过（前端不会产生）
        keep.add(instance_id)
        transform = item.get("transform") or {}
        position = transform.get("position") or [0.0, 0.0, 0.0]
        fit = item.get("fit") or {}
        row = existing.get(instance_id)
        if row is None:
            row = SceneInstance(scene_id=scene_id, instance_id=instance_id, data=item)
            db.add(row)
        else:
            row.data = item
        row.model_id = (item.get("model") or {}).get("modelId")
        row.alias = (item.get("alias") or "")[:128]
        row.category = ((item.get("info") or {}).get("category") or "")[:64] or None
        row.sort_order = order
        pos = [_num(position[i], 0.0) if i < len(position) else 0.0 for i in range(3)]
        row.pos_x, row.pos_y, row.pos_z = pos[0], pos[1], pos[2]
        # rotation_y 键列只存欧拉 Y 分量（便于统计/排序），权威仍在 data.transform.rotation
        rot = transform.get("rotation")
        if isinstance(rot, (list, tuple)) and len(rot) >= 3:
            row.rotation_y = _num(rot[1], 0.0)
        else:
            row.rotation_y = _num(transform.get("rotationY"), 0.0)
        row.scale = _num(transform.get("scale"), 1.0)
        row.real_height_mm = _num(fit.get("realHeightMm"))
        row.model_height_m = _num(fit.get("modelHeightM"))

    for instance_id, row in existing.items():
        if instance_id not in keep:
            await db.delete(row)

    # —— 标注索引重建（write-through 派生）——
    await db.execute(delete(SceneAnnotation).where(SceneAnnotation.scene_id == scene_id))
    for row in _derive_annotations(scene_id, instances):
        db.add(row)

    scene.version = int(scene.version or 1) + 1
    await db.commit()
    await db.refresh(scene)

    fresh = await load_instances(db, scene_id)
    return to_document(scene, fresh)


async def delete_scene(db: AsyncSession, user: User, scene_id: str) -> None:
    """软删场景（保留实例/标注行便于审计与恢复）。"""
    scene = await get_scene(db, user, scene_id)
    assert scene is not None
    scene.deleted_at = _now()
    await db.commit()


# ==========================================================================
# 发布 / 清单导出
# ==========================================================================
async def publish_scene(db: AsyncSession, user: User, scene_id: str) -> Dict[str, Any]:
    """生成 manifest 快照并置为已发布。阻断级问题 → 400（服务端兜底体检）。"""
    scene = await get_scene(db, user, scene_id)
    assert scene is not None
    rows = await load_instances(db, scene_id)
    manifest = build_manifest(scene, [r.data for r in rows if isinstance(r.data, dict)],
                             generated_at=_now().isoformat())

    problems = validate_for_publish(manifest)
    if problems:
        raise HTTPException(status_code=400, detail="；".join(problems))

    scene.published_manifest = manifest
    scene.published_at = _now()
    scene.status = "published"
    scene.version = int(scene.version or 1) + 1
    # 匿名取帧令牌：每次发布轮换（泄露可重发布刷新），发布者随展厅链接分发
    scene.publish_token = secrets.token_urlsafe(32)
    await db.commit()
    await db.refresh(scene)

    return {
        "version": int(scene.version or 1),
        "instanceCount": len(manifest.get("products") or []),
        "hotspotCount": int((manifest.get("stats") or {}).get("hotspotCount") or 0),
        "publishToken": scene.publish_token,
    }


async def get_published_manifest(db: AsyncSession, scene_id: str) -> Optional[Dict[str, Any]]:
    """匿名读取已发布清单（前台展厅用）。仅 status=published 且快照存在时返回。"""
    stmt = select(Scene).where(Scene.id == scene_id, Scene.deleted_at.is_(None))
    res = await db.execute(stmt)
    scene = res.scalars().first()
    if scene is None or scene.status != "published" or not scene.published_manifest:
        return None
    return {
        "sceneId": scene.id,
        "name": scene.name,
        "status": scene.status,
        "publishedAt": _iso(scene.published_at),
        "version": int(scene.version or 1),
        "data": scene.published_manifest,
    }


async def get_live_manifest(db: AsyncSession, user: User, scene_id: str) -> Dict[str, Any]:
    """实时装配清单（编辑器预览用；可看未发布的草稿当前态）。"""
    scene = await get_scene(db, user, scene_id)
    assert scene is not None
    rows = await load_instances(db, scene_id)
    manifest = build_manifest(scene, [r.data for r in rows if isinstance(r.data, dict)],
                             generated_at=_now().isoformat())
    return {
        "sceneId": scene.id,
        "name": scene.name,
        "status": scene.status,
        "publishedAt": _iso(scene.published_at),
        "version": int(scene.version or 1),
        "data": manifest,
    }


# ==========================================================================
# 数据面板：匿名白名单代理取帧（2026-09-18）
# ==========================================================================
async def get_public_panel_frame(
    db: AsyncSession,
    scene_id: str,
    panel_id: str,
    token: Optional[str] = None,
    entity_id: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """已发布场景的数据面板取一帧（匿名可读，**永不白屏**）。

    ★ 安全设计（对应融合方案 §5.6-1，本端点是数据面板价值链的总闸）：
      ① **发布快照即白名单**：只认 `published_manifest.panels` 里存在的面板，
        草稿 / 未发布 / 面板不存在一律返回 None（API 层转 404，不泄露存在性）；
      ② **publish_token**（数据源处理设计 v1.0 §5.2）：场景设置令牌后必须携带
        匹配 token，否则 403（防 scene_id/panel_id 遍历；NULL=灰度兼容不校验）；
      ③ **datasourceId 不可枚举**：只允许快照面板绑定的数据源 id —— 匿名调用者
        无法拿任意 id 探测/读取其它数据源（与 /dashboard/frames 需登录形成互补）；
      ④ **永不白屏**：数据源停用 / 取数失败 / 帧异常 → 回退演示帧（fallback=True +
        error 说明），HTTP 恒 200 —— 前台展示层只管渲染，无需处理取数异常分支；
      ⑤ **实体作用域白名单**（2026-09-19 S3.5 下钻）：仅当快照面板声明
        `binding.entityScope='selected'` 时才接受调用方 `entity_id`，且必须命中
        **快照内商品的 entityId**；越权/失效值静默忽略（回退默认作用域，不报错不白屏）。

    Returns:
        统一帧 dict（build_frame 产物 + server_ts 供前端断连判定）；
        场景不可匿名读或面板不在快照中 → None。
    """
    published = await get_published_manifest(db, scene_id)
    if published is None:
        return None

    # 令牌校验：场景设置 publish_token 后强制匹配（每次发布轮换；常量时间比较防时序侧信道）
    scene = await db.get(Scene, scene_id)
    required_token = (scene.publish_token if scene else None) or None
    if required_token and not secrets.compare_digest(str(token or "").strip(), required_token):
        raise HTTPException(status_code=403, detail="面板取数令牌无效或已过期")

    manifest = published.get("data") or {}
    panel = next(
        (p for p in (manifest.get("panels") or []) if str(p.get("id")) == str(panel_id)),
        None,
    )
    if panel is None:
        return None

    binding = panel.get("binding") or {}
    # ★ 实体作用域（2026-09-19 S3.5）：只认声明了 entityScope='selected' 的面板 + 快照白名单。
    #   越权/失效的 entity_id 静默忽略 —— 回退数据源默认作用域并照常返帧（永不白屏优先）。
    scoped_entity: Optional[str] = None
    if str(binding.get("entityScope") or "") == "selected" and entity_id:
        allowed = {
            str(p.get("entityId"))
            for p in (manifest.get("products") or [])
            if isinstance(p, dict) and p.get("entityId")
        }
        candidate = str(entity_id).strip()
        if candidate in allowed:
            scoped_entity = candidate
        else:
            logger.info(
                f"[ScenesAPI] 面板实体作用域越权/失效已忽略 scene={scene_id} panel={panel_id} "
                f"entity_id={candidate[:64]}"
            )
    fields_map: Optional[Dict[str, Any]] = None
    fields = binding.get("fields")
    if isinstance(fields, list) and fields:
        # {label: path} 映射交给 dashboard_frame_service.map_fields → frame.data[label]=值
        fields_map = {
            str(f.get("label") or "指标"): str(f.get("path"))
            for f in fields
            if isinstance(f, dict) and str(f.get("path") or "").strip()
        } or None

    ds: Optional[TwinDatasource] = None
    ds_id = str(binding.get("datasourceId") or "").strip()
    if ds_id:
        res = await db.execute(select(TwinDatasource).where(TwinDatasource.id == ds_id))
        ds = res.scalars().first()

    if ds is None or not ds.is_active:
        frame = build_frame(
            ds, raw=fallback_raw(), fields=fields_map, fallback=True, error="数据源不可用",
            entity_id=scoped_entity,
        )
    else:
        raw, err = await fetch_raw(ds, entity_id=scoped_entity)
        if err:
            # 取数失败也回退演示帧（与 /dashboard/frames 同语义），并记日志便于排查
            logger.warning(f"[ScenesAPI] 面板取数失败 scene={scene_id} panel={panel_id} ds={ds_id}: {err}")
            frame = build_frame(ds, raw=fallback_raw(), fields=fields_map, fallback=True, error=err,
                                entity_id=scoped_entity)
        else:
            frame = build_frame(ds, raw=raw, fields=fields_map, entity_id=scoped_entity)

    # server_ts：前端「3s 无帧 → 数据已过期」判定的时钟基准（数据源处理设计 §4.2）
    frame["server_ts"] = _now().isoformat()
    # 成功帧落时序库（P2 历史回填数据源）：只写绑定字段白名单路径，演示帧绝不入库
    await _persist_panel_points(db, frame, fields, panel_id, ds)
    return frame


async def _persist_panel_points(
    db: AsyncSession,
    frame: Dict[str, Any],
    fields: Optional[List[Dict[str, Any]]],
    panel_id: str,
    ds: Optional[TwinDatasource],
) -> None:
    """把面板成功帧的绑定字段（白名单路径）写入 metric_series，供历史窗回填。

    - 只写 binding.fields 声明的路径（非数值/布尔跳过）→ 表体积与绑定字段数成正比；
    - metric = 原始路径（如 env.temperature），与 /dashboard 侧同键；
    - 任何异常只记日志，绝不影响取帧响应（永不白屏铁律）。
    """
    try:
        if frame.get("fallback") or not fields:
            return
        raw = frame.get("raw")
        if not isinstance(raw, dict):
            return
        pts = []
        for f in fields:
            path = str((f or {}).get("path") or "").strip()
            if not path:
                continue
            v = resolve_json_path(raw, path)
            if isinstance(v, bool) or not isinstance(v, (int, float)):
                continue
            pts.append({
                "metric": path,
                "value": float(v),
                "entity_id": panel_id,
                "datasource_id": ds.id if ds else None,
                "tenant_id": None,
                "ts": _now(),
            })
        if pts:
            await append_points(db, pts)
    except Exception as e:  # noqa: BLE001 —— 落库失败不影响取帧
        logger.warning(f"[ScenesAPI] 面板帧落时序库失败 panel={panel_id}: {e}")


async def get_public_panel_history(
    db: AsyncSession,
    scene_id: str,
    panel_id: str,
    minutes: int = 5,
    token: Optional[str] = None,
) -> Optional[Dict[str, Any]]:
    """已发布场景数据面板的历史序列（匿名可读，P2 历史回填）。

    - 与 get_public_panel_frame 同款安全闸：发布白名单 + publish_token + 字段白名单；
    - 数据源：metric_series（panel-frame 成功帧自动落点）；
    - 返回按绑定 label 分组的序列，前端断连重连后一次补满折线。
    """
    published = await get_published_manifest(db, scene_id)
    if published is None:
        return None
    scene = await db.get(Scene, scene_id)
    required_token = (scene.publish_token if scene else None) or None
    if required_token and not secrets.compare_digest(str(token or "").strip(), required_token):
        raise HTTPException(status_code=403, detail="面板取数令牌无效或已过期")

    manifest = published.get("data") or {}
    panel = next(
        (p for p in (manifest.get("panels") or []) if str(p.get("id")) == str(panel_id)),
        None,
    )
    if panel is None:
        return None

    binding = panel.get("binding") or {}
    ds_id = str(binding.get("datasourceId") or "").strip() or None
    until = _now()
    since = until - timedelta(minutes=max(1, min(60, int(minutes or 5))))

    series: List[Dict[str, Any]] = []
    for f in binding.get("fields") or []:
        path = str((f or {}).get("path") or "").strip()
        if not path:
            continue
        try:
            pts = await query_series(
                db, entity_id=panel_id, metric=path, datasource_id=ds_id,
                tenant_id=None, since=since, until=until, max_points=120,
            )
        except Exception as e:  # noqa: BLE001 —— 查询失败该序列置空，不影响其它字段
            logger.warning(f"[ScenesAPI] 面板历史查询失败 panel={panel_id} path={path}: {e}")
            pts = []
        series.append({
            "label": str((f or {}).get("label") or path),
            "path": path,
            "unit": (f or {}).get("unit"),
            "points": [
                {
                    "ts": p["ts"].isoformat() if isinstance(p.get("ts"), datetime) else p.get("ts"),
                    "value": p.get("value"),
                }
                for p in pts if isinstance(p.get("value"), (int, float))
            ],
        })
    return {"series": series, "server_ts": _now().isoformat()}


# ==========================================================================
# 数据面板：匿名 WS 推送（P2 尾巴，协议对齐 /dashboard/ws）
# ==========================================================================
def filter_panel_ids(
    manifest_panels: List[Dict[str, Any]], requested: List[str]
) -> tuple[List[str], List[str]]:
    """按发布快照过滤请求的 panel_id（纯函数，便于单测）。

    Returns:
        (合法且在快照中的 id 列表（保序去重）, 被拒绝的 id 列表)
    """
    known = {str(p.get("id")) for p in (manifest_panels or []) if isinstance(p, dict)}
    valid: List[str] = []
    rejected: List[str] = []
    for pid in requested or []:
        pid = str(pid or "").strip()
        if not pid:
            continue
        if pid in known and pid not in valid:
            valid.append(pid)
        elif pid not in known:
            rejected.append(pid)
    return valid, rejected


async def get_public_ws_context(
    db: AsyncSession, scene_id: str, token: Optional[str] = None
) -> Optional[Dict[str, Any]]:
    """匿名 WS 连接准入校验（握手一次性；泵内取帧仍走 get_public_panel_frame 全闸）。

    Returns:
        {"panel_ids": 快照内全部合法面板 id}；场景不可匿名读 → None（close 4404）；
        令牌不匹配 → HTTPException(403)（handler 转 close 4403）。
    """
    published = await get_published_manifest(db, scene_id)
    if published is None:
        return None
    scene = await db.get(Scene, scene_id)
    required_token = (scene.publish_token if scene else None) or None
    if required_token and not secrets.compare_digest(str(token or "").strip(), required_token):
        raise HTTPException(status_code=403, detail="面板取数令牌无效或已过期")
    manifest = published.get("data") or {}
    panel_ids = [
        str(p.get("id")) for p in (manifest.get("panels") or [])
        if isinstance(p, dict) and str(p.get("id") or "").strip()
    ]
    return {"panel_ids": panel_ids}
