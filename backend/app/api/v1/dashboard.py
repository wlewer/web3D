"""
Web3D Backend - 数字孪生看板路由
===================================
端点：
  GET  /api/v1/dashboard/park/{park_id}/buildings/{building_id}  园区单栋建筑指标（Phase 2，模拟）
  GET  /api/v1/dashboard/frames                                  统一数据帧出口（S1-2，需登录）
  WS   /api/v1/dashboard/ws                                      实时帧推送（S1-3，token 鉴权）

鉴权策略（S1-0，P0）
--------------------
- `/frames` 与 `/ws` **必须登录**，并按数据源归属隔离（`datasource_service.can_access` 单一真源）。
- `/park/...` 保留 `get_optional_current_user`（历史端点，避免破坏既有调用；Phase 3 再收严）。

资源治理（S1 质量审查后加固）
-----------------------------
- 单连接订阅数上限 `MAX_SUBS_PER_CONN`、采样间隔上限 `MAX_INTERVAL`（防恶意/误用拖垮实例）。
- 断开/退订时 **cancel 后 await 回收**，杜绝「已退订仍收帧」与僵尸任务。
- 后台采样与落库失败不再静默：`logger.warning` 记录（不阻断实时链路）。

WS 协议（JSON 文本帧）
---------------------
客户端 → 服务端：
  {"action":"subscribe","datasource_id":"...","entity_id":"...","fields":{"温度":"env.temperature"},"interval":5}
  {"action":"unsubscribe","datasource_id":"..."}
  {"action":"publish","datasource_id":"...","data":{...},"entity_id":"..."}   # 供连接器/联调注入帧
  {"action":"ping"}
服务端 → 客户端：
  {"type":"frame", ...DashboardFrame}
  {"type":"subscribed"|"unsubscribed"|"pong"|"published"|"error", ...}

★ 已知取舍：WS 握手 token 走查询参数（浏览器 WebSocket API 无法自定义请求头），
  存在落入访问日志/代理日志的风险。缓解：服务端不记录该参数；后续可改为
  「短时 ticket」或首帧 auth 握手。
"""
from __future__ import annotations

import asyncio
import json
from typing import Optional

from fastapi import (
    APIRouter,
    Depends,
    HTTPException,
    Query,
    WebSocket,
    WebSocketDisconnect,
)
from loguru import logger
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import decode_token, is_token_blacklisted
from app.database import async_session_maker, get_db
from app.dependencies import get_current_user, get_optional_current_user
from app.models.datasource import TwinDatasource
from app.models.user import User
from app.schemas.dashboard import BuildingMetrics, DashboardFrame
from app.services import datasource_service as ds_svc
from app.services import metric_series_service as ms_svc
from app.services.dashboard_frame_service import build_frame, fallback_raw, fetch_raw
from app.services.dashboard_service import DashboardService
from app.services.ws_hub import MAX_QUEUE_SIZE, dashboard_ws_hub

router = APIRouter(prefix="/dashboard", tags=["数字孪生看板"])

MIN_INTERVAL = 2            # 采样间隔下限（秒），防打爆对端
DEFAULT_INTERVAL = 5        # 默认采样间隔（秒）
MAX_INTERVAL = 3600         # 采样间隔上限（秒）
MAX_SUBS_PER_CONN = 10      # 单连接订阅数上限（防订阅风暴）


def _parse_fields(fields: Optional[str]) -> Optional[dict]:
    """解析 `fields` 查询参数（JSON 字符串 → dict）。"""
    if not fields:
        return None
    try:
        parsed = json.loads(fields)
    except Exception as exc:  # noqa: BLE001
        raise HTTPException(status_code=400, detail=f"fields 必须是 JSON 对象：{exc}") from exc
    if not isinstance(parsed, dict):
        raise HTTPException(status_code=400, detail="fields 必须是 JSON 对象")
    return {str(k): str(v) for k, v in parsed.items()}


def clamp_interval(value: object, fallback: object = None) -> int:
    """
    归一采样间隔：客户端值 → 数据源配置值 → 默认值（逐级回退）；再夹到
    `[MIN_INTERVAL, MAX_INTERVAL]`。

    抽成纯函数以便单测（WS 长连接在无 portal 的测试环境下不便稳定覆盖）。
    """
    interval = DEFAULT_INTERVAL
    for candidate in (value, fallback):
        if candidate is None or candidate == "":
            continue
        try:
            interval = int(candidate)  # type: ignore[arg-type]
            break
        except (TypeError, ValueError):
            continue  # 非法值 → 继续尝试下一级回退
    return max(MIN_INTERVAL, min(MAX_INTERVAL, interval))


# ==================== Phase 2 遗留端点（保持原样） ====================

@router.get(
    "/park/{park_id}/buildings/{building_id}",
    response_model=BuildingMetrics,
    summary="园区单栋建筑数字孪生指标",
)
async def get_building_metrics(
    park_id: str,
    building_id: str,
    current_user: User | None = Depends(get_optional_current_user),
) -> BuildingMetrics:
    """
    园区单栋建筑的数字孪生指标。

    当前由 DashboardService 返回「确定性 + 时间分桶」的模拟数据；
    ★ 接缝处（见 service）未来替换为真实 IoT / 数据库查询，接口契约不变。
    """
    return await DashboardService.get_building_metrics(park_id, building_id)


# ==================== S1-2 统一数据帧出口（拉取） ====================

@router.get("/frames", response_model=DashboardFrame, summary="统一数据帧出口（拉取）")
async def get_dashboard_frame(
    datasource_id: Optional[str] = Query(default=None, description="数据源 ID；缺省返回演示数据"),
    entity_id: Optional[str] = Query(default=None, description="孪生实体 ID（时序/联动用）"),
    fields: Optional[str] = Query(default=None, description='JSON：{"槽位":"JSON路径"}'),
    persist: bool = Query(default=False, description="是否把本帧数值写入时序库（趋势图用）"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    拉取一帧数据（永不白屏）：
      ① 未指定数据源 → 返回演示数据（fallback=True）
      ② 数据源停用 / 取数失败 → 回退演示数据 + 携带 error 说明
      ③ 正常 → 按 fields 映射返回业务键值
    """
    parsed_fields = _parse_fields(fields)

    if not datasource_id:
        return build_frame(
            None,
            raw=fallback_raw(),
            fields=parsed_fields,
            entity_id=entity_id,
            fallback=True,
            error="未指定数据源，返回演示数据",
        )

    ds = await ds_svc.get_datasource(db, current_user, datasource_id)

    if not ds.is_active:
        return build_frame(
            ds,
            raw=fallback_raw(),
            fields=parsed_fields,
            entity_id=entity_id,
            fallback=True,
            error="数据源已停用",
        )

    raw, err = await fetch_raw(ds, entity_id=entity_id)
    if err:
        logger.info(f"[dashboard] 取数失败 ds={ds.id} type={ds.type} entity={entity_id}: {err}")
        return build_frame(
            ds,
            raw=fallback_raw(),
            fields=parsed_fields,
            entity_id=entity_id,
            fallback=True,
            error=err,
        )

    frame = build_frame(ds, raw=raw, fields=parsed_fields, entity_id=entity_id)

    if persist:
        await ms_svc.append_points(
            db,
            ms_svc.points_from_frame(
                raw,
                entity_id=entity_id,
                datasource_id=ds.id,
                tenant_id=ds.tenant_id,
            ),
        )

    return frame


# ==================== 时序指标清理（保留策略） ====================

@router.post("/metrics/purge", summary="清理过期时序指标（保留策略）")
async def purge_metrics(
    retention_days: Optional[int] = Query(default=None, ge=1, le=3650, description="保留天数，缺省取配置"),
    ds_id: Optional[str] = Query(default=None, description="仅清理该数据源（可选）"),
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    按保留期清理 `metric_series`（防表无限增长）。

    范围：平台管理员清全部；其余用户**仅清自己租户**的数据。

    ★ P0-A1 修复：原先 `tenant_id = None if is_platform_admin else user.tenant_id`，
    而非管理员且 `tenant_id` 为空时会把 `None` 传给 service，命中「不过滤」分支
    → **删除全库所有租户**的时序点（不可逆）。现改为显式 403 拒绝。
    """
    is_platform_admin = (
        getattr(current_user, "role", None) == "admin"
        and getattr(current_user, "tenant_id", None) is None
    )
    if is_platform_admin:
        tenant_id = None
    else:
        tenant_id = getattr(current_user, "tenant_id", None)
        if not tenant_id:
            raise HTTPException(
                status_code=403,
                detail="缺少租户上下文，禁止清理时序数据（请联系平台管理员）",
            )
    deleted = await ms_svc.purge_old_metrics(
        db,
        retention_days=retention_days,
        tenant_id=tenant_id,
        datasource_id=ds_id,
        allow_all=is_platform_admin,
    )
    return {
        "deleted": deleted,
        "retention_days": retention_days,
        "scope": "all" if is_platform_admin else "tenant",
    }


# ==================== S1-3 实时帧推送（WS） ====================

async def _ws_authenticate(token: Optional[str], db: AsyncSession) -> Optional[User]:
    """WS 握手鉴权（token 走查询参数）。失败返回 None（调用方以 4401 关闭）。"""
    if not token:
        return None
    try:
        if await is_token_blacklisted(token):
            return None
        payload = decode_token(token, token_type="access")
        user_id = payload.get("sub")
    except Exception:  # noqa: BLE001 — 任何解码异常一律视为未认证
        return None
    if not user_id:
        return None
    res = await db.execute(select(User).where(User.id == user_id))
    user = res.scalar_one_or_none()
    if user is None or user.status != "active":
        return None
    return user


async def _load_owned_datasource(ds_id: str, user: User) -> Optional[TwinDatasource]:
    """后台任务专用：独立会话加载数据源，并用**唯一归属判定**校验（与 HTTP 路径同源）。"""
    try:
        async with async_session_maker() as session:
            res = await session.execute(
                select(TwinDatasource).where(TwinDatasource.id == ds_id)
            )
            ds = res.scalar_one_or_none()
    except Exception as exc:  # noqa: BLE001
        logger.warning(f"[dashboard] 加载数据源失败 ds={ds_id}: {exc}")
        return None
    if ds is None or not ds_svc.can_access(user, ds):
        return None
    return ds


async def _persist_frame(ds: TwinDatasource, raw: dict, entity_id: Optional[str]) -> None:
    """把帧数值写入时序库（S1-7）；失败**记录告警**但不阻断实时推送。"""
    try:
        async with async_session_maker() as session:
            await ms_svc.append_points(
                session,
                ms_svc.points_from_frame(
                    raw,
                    entity_id=entity_id,
                    datasource_id=ds.id,
                    tenant_id=ds.tenant_id,
                ),
            )
    except Exception as exc:  # noqa: BLE001 — 落库失败不阻断实时链路，但必须可观测
        logger.warning(f"[dashboard] 时序落库失败 ds={ds.id} entity={entity_id}: {exc}")


@router.websocket("/ws")
async def dashboard_ws(
    websocket: WebSocket,
    token: Optional[str] = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    """实时帧推送。连接后由客户端 `subscribe`，服务端按 interval 推送统一帧。"""
    user = await _ws_authenticate(token, db)
    if user is None:
        await websocket.close(code=4401)
        return

    await websocket.accept()

    queue: asyncio.Queue = asyncio.Queue(maxsize=MAX_QUEUE_SIZE)
    samplers: dict[str, asyncio.Task] = {}
    subs: dict[str, dict] = {}

    async def sender() -> None:
        while True:
            frame = await queue.get()
            await websocket.send_json({"type": "frame", **frame})

    async def sampler(ds_id: str, interval: int) -> None:
        """REST 数据源定时采样（推流 + 落库）；错误只降级不中断。"""
        while True:
            await asyncio.sleep(interval)
            ds = await _load_owned_datasource(ds_id, user)
            if ds is None or not ds.is_active:
                continue
            current = subs.get(ds_id, {})
            # ★ S3：把订阅时指定的实体传给取数（端点/参数中的 {entity_id} 占位生效）
            raw, err = await fetch_raw(ds, entity_id=current.get("entity_id"))
            frame = build_frame(
                ds,
                raw=fallback_raw() if err else raw,
                fields=current.get("fields"),
                entity_id=current.get("entity_id"),
                fallback=bool(err),
                error=err,
            )
            dashboard_ws_hub.publish(ds_id, frame)
            if not err:
                await _persist_frame(ds, raw, current.get("entity_id"))

    sender_task = asyncio.create_task(sender())

    try:
        while True:
            try:
                msg = await websocket.receive_json()
            except Exception:  # noqa: BLE001 — 非 JSON 帧：提示后继续
                await websocket.send_json({"type": "error", "error": "消息必须是 JSON"})
                continue

            action = (msg or {}).get("action")

            if action == "ping":
                await websocket.send_json({"type": "pong"})
                continue

            if action == "subscribe":
                ds_id = str(msg.get("datasource_id") or "")
                if not ds_id:
                    await websocket.send_json({"type": "error", "error": "缺少 datasource_id"})
                    continue
                # ★ 订阅数上限（同一 ds 重复订阅不计数）
                if ds_id not in subs and len(subs) >= MAX_SUBS_PER_CONN:
                    await websocket.send_json(
                        {"type": "error", "error": f"订阅数超限（上限 {MAX_SUBS_PER_CONN}）"}
                    )
                    continue
                ds = await _load_owned_datasource(ds_id, user)
                if ds is None:
                    await websocket.send_json({"type": "error", "error": "数据源不存在或无权访问"})
                    continue

                interval = clamp_interval(msg.get("interval"), ds.refresh_interval)

                subs[ds_id] = {
                    "fields": msg.get("fields") if isinstance(msg.get("fields"), dict) else None,
                    "entity_id": msg.get("entity_id"),
                    "interval": interval,
                }
                dashboard_ws_hub.subscribe(ds_id, queue)

                # REST 数据源：启动采样任务（ws 数据源由外部 publish 驱动）
                existing = samplers.pop(ds_id, None)
                if existing:
                    existing.cancel()
                if ds.type == "rest":
                    samplers[ds_id] = asyncio.create_task(sampler(ds_id, interval))

                await websocket.send_json(
                    {"type": "subscribed", "datasource_id": ds_id, "interval": interval, "datasource_type": ds.type}
                )
                continue

            if action == "unsubscribe":
                ds_id = str(msg.get("datasource_id") or "")
                dashboard_ws_hub.unsubscribe(ds_id, queue)
                subs.pop(ds_id, None)
                task = samplers.pop(ds_id, None)
                if task:
                    task.cancel()
                    await asyncio.gather(task, return_exceptions=True)
                await websocket.send_json({"type": "unsubscribed", "datasource_id": ds_id})
                continue

            if action == "publish":
                # 供连接器 / 联调注入一帧（校验归属，写入时序库）
                ds_id = str(msg.get("datasource_id") or "")
                data = msg.get("data")
                if not ds_id or not isinstance(data, dict):
                    await websocket.send_json({"type": "error", "error": "publish 需要 datasource_id 与 data"})
                    continue
                ds = await _load_owned_datasource(ds_id, user)
                if ds is None:
                    await websocket.send_json({"type": "error", "error": "数据源不存在或无权访问"})
                    continue
                entity_id = subs.get(ds_id, {}).get("entity_id") or msg.get("entity_id")
                frame = build_frame(ds, raw=data, fields=subs.get(ds_id, {}).get("fields"), entity_id=entity_id)
                delivered = dashboard_ws_hub.publish(ds_id, frame)
                await _persist_frame(ds, data, entity_id)
                await websocket.send_json({"type": "published", "datasource_id": ds_id, "delivered": delivered})
                continue

            await websocket.send_json({"type": "error", "error": f"未知 action：{action}"})

    except WebSocketDisconnect:
        pass
    except Exception as exc:  # noqa: BLE001 — 连接级异常统一走清理
        logger.warning(f"[dashboard] WS 异常关闭 user={getattr(user, 'id', None)}: {exc}")
    finally:
        # ★ cancel 后必须 await 回收，否则在途协程可能继续推帧/写库（僵尸任务）
        for ds_id in list(subs.keys()):
            dashboard_ws_hub.unsubscribe(ds_id, queue)
        pending = list(samplers.values())
        for task in pending:
            task.cancel()
        if pending:
            await asyncio.gather(*pending, return_exceptions=True)
        samplers.clear()
        subs.clear()
        sender_task.cancel()
        await asyncio.gather(sender_task, return_exceptions=True)
