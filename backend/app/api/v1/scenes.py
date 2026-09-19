"""
展厅场景编排 API（scenes）
==========================
  GET    /api/v1/scenes                            场景列表（含实例数/热点数）
   POST   /api/v1/scenes                            新建场景
   POST   /api/v1/scenes/note-image                 上传子标注配图（返回 /app/scene-notes/…）
   GET    /api/v1/scenes/{scene_id}                 取场景文档（SceneDocument）
  PUT    /api/v1/scenes/{scene_id}                 整集保存（乐观锁，冲突 409）
  DELETE /api/v1/scenes/{scene_id}                 软删（204）
  POST   /api/v1/scenes/{scene_id}/publish         发布（生成 manifest 快照，体检不过 400）
  GET    /api/v1/scenes/{scene_id}/manifest        实时清单（编辑器预览，需登录）
  GET    /api/v1/scenes/public/{scene_id}/manifest 已发布清单（匿名可读，前台展厅）

安全（延续项目 S1-0 铁律）
--------------------------
- 除 `/public/...` 外全部 `get_current_user`：未登录一律 401。
- 租户隔离：越权一律 404（不泄露存在性）。
- `/public/...` 只在 `status == 'published'` 时返回快照，草稿永不可匿名读。

字段大小写：本路由**直接输出 camelCase**（与前端 SceneDocument 对齐，
同时让 axios 拦截器幂等、避免响应体积翻倍）—— 详见 app/schemas/scene.py 文件头。
"""
from typing import Any, Dict, Optional
import os
import uuid

import asyncio
from typing import Any, Dict, Optional

from fastapi import (APIRouter, Depends, File, HTTPException, Query, Request,
                     Response, UploadFile, WebSocket, WebSocketDisconnect, status)
from loguru import logger
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import BACKEND_DIR
from app.database import get_db
from app.dependencies import get_current_user
from app.models.user import User
from app.schemas.scene import (
    SceneCreate,
    SceneDocumentResponse,
    SceneListResponse,
    SceneManifestResponse,
    ScenePublicListResponse,
    ScenePublishResponse,
    SceneSave,
)
from app.services import scene_service as svc
from app.services.rate_limit import PANEL_RATE_LIMITER

router = APIRouter(prefix="/scenes", tags=["展厅场景"])


@router.get("", response_model=SceneListResponse, summary="场景列表")
async def list_scenes(
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    rows = await svc.list_scenes(db, current_user)
    return {"success": True, "total": len(rows), "data": rows}


@router.post(
    "", response_model=SceneDocumentResponse, status_code=status.HTTP_201_CREATED,
    summary="新建场景",
)
async def create_scene(
    payload: SceneCreate,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    doc = await svc.create_scene(db, current_user, payload)
    return {"success": True, "data": doc, "version": doc.get("version")}


@router.post("/note-image", summary="上传子标注配图")
async def upload_note_image(
    file: UploadFile = File(..., description="标注配图（PNG/JPEG/WebP，≤2MB）"),
    current_user: User = Depends(get_current_user),
):
    """
    上传子标注配图 → 落 `backend/static/scene-notes/`，返回 `/app/scene-notes/<uuid>.<ext>`。

    ★ 设计要点（为什么独立端点 + 不自建目录）：
      - 不能复用 `/static-models/**`：该前缀有扩展名白名单（仅 3D 模型），图片会被 404 拦截；
        故走 `/app/**`（→ backend/static/），与租户 logo 同一挂载，图片可直读。
      - 不走 base64 直存：海报 base64 曾致发布快照膨胀至 7.3MB，标注配图从第一天就存 URL。
      - 需登录（与 scenes 其它写操作一致）；目录自动创建，文件名 uuid 防碰撞/防遍历。
    """
    try:
        allowed = {"image/png", "image/jpeg", "image/webp"}
        if file.content_type not in allowed:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"仅支持 PNG / JPEG / WebP 图片（收到 {file.content_type}）",
            )
        contents = await file.read()
        if len(contents) > 2 * 1024 * 1024:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="图片不能超过 2MB")

        static_dir = BACKEND_DIR / "static" / "scene-notes"
        static_dir.mkdir(parents=True, exist_ok=True)

        ext = os.path.splitext(file.filename or "note.png")[1].lower()
        if ext not in {".png", ".jpg", ".jpeg", ".webp"}:
            ext = ".png"
        filename = f"{uuid.uuid4().hex}{ext}"
        (static_dir / filename).write_bytes(contents)

        url = f"/app/scene-notes/{filename}"
        logger.info(f"[ScenesAPI] 标注配图已上传 user={current_user.id}: {url}")
        return {"success": True, "url": url}
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001 —— 统一转 500，避免裸异常泄漏
        logger.error(f"[ScenesAPI] 标注配图上传失败: {e}")
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"上传失败: {e}")


@router.get(
    "/public",
    response_model=ScenePublicListResponse,
    summary="已发布场景列表（匿名可读，前台「空间展厅」入口）",
)
async def list_public_scenes(db: AsyncSession = Depends(get_db)):
    """所有已发布场景的轻量卡片数据（封面/名称/统计），草稿与软删不出现。"""
    rows = await svc.list_published_public(db)
    return {"success": True, "total": len(rows), "data": rows}


@router.get(
    "/public/{scene_id}/manifest",
    response_model=SceneManifestResponse,
    summary="已发布场景清单（匿名可读，前台展厅消费）",
)
async def get_public_manifest(scene_id: str, db: AsyncSession = Depends(get_db)):
    """前台展厅入口：只返回已发布快照；未发布/不存在一律 404。"""
    result = await svc.get_published_manifest(db, scene_id)
    if result is None:
        raise HTTPException(status_code=404, detail="场景未发布或不存在")
    return {"success": True, **result}


@router.get(
    "/public/{scene_id}/panel-frame",
    summary="已发布场景数据面板取一帧（匿名白名单代理，永不白屏）",
)
async def get_public_panel_frame(
    scene_id: str,
    request: Request,
    panel_id: str = Query(description="面板 id（必须存在于发布快照 panels 中）"),
    token: Optional[str] = Query(default=None, description="发布令牌（场景设置 publish_token 后必填）"),
    entity_id: Optional[str] = Query(
        default=None,
        description="实体下钻 id（仅面板声明 entityScope='selected' 时生效，且须命中快照商品 entityId 白名单）",
    ),
    db: AsyncSession = Depends(get_db),
):
    """
    前台展厅「空间锚定数据面板」的唯一取数口（2026-09-18）。

    ★ 四+一条安全/可用性铁律（服务层同款）：
      ① 发布快照即白名单 —— panel_id 不在快照中 → 404（不泄露存在性）；
      ② publish_token —— 场景设置令牌后必须携带匹配 token，否则 403；
      ③ datasourceId 不可枚举 —— 只代理快照面板绑定的数据源；
      ④ 永不白屏 —— 数据源停用/取数失败回退演示帧（fallback=True），HTTP 恒 200；
      ⑤ 实体下钻白名单（2026-09-19）—— entity_id 仅对 entityScope='selected' 的面板生效，
         且必须命中快照内商品 entityId；越权值静默忽略（不泄露、不报错）。
    """
    if not PANEL_RATE_LIMITER.hit(f"pf:{request.client.host if request.client else 'unknown'}"):
        raise HTTPException(status_code=429, detail="请求过于频繁，请稍后再试")
    frame = await svc.get_public_panel_frame(db, scene_id, panel_id, token, entity_id)
    if frame is None:
        raise HTTPException(status_code=404, detail="面板不存在或场景未发布")
    return {"success": True, "data": frame}


@router.get(
    "/public/{scene_id}/panel-history",
    summary="已发布场景数据面板历史序列（匿名，P2 断连重连回填）",
)
async def get_public_panel_history(
    scene_id: str,
    request: Request,
    panel_id: str = Query(description="面板 id（必须存在于发布快照 panels 中）"),
    minutes: int = Query(default=5, ge=1, le=60, description="历史窗长（分钟，1-60，缺省 5）"),
    token: Optional[str] = Query(default=None, description="发布令牌（场景设置 publish_token 后必填）"),
    db: AsyncSession = Depends(get_db),
):
    """返回面板绑定字段在最近 N 分钟的时序点（来自 panel-frame 成功帧的自动落点）。"""
    if not PANEL_RATE_LIMITER.hit(f"ph:{request.client.host if request.client else 'unknown'}"):
        raise HTTPException(status_code=429, detail="请求过于频繁，请稍后再试")
    result = await svc.get_public_panel_history(db, scene_id, panel_id, minutes, token)
    if result is None:
        raise HTTPException(status_code=404, detail="面板不存在或场景未发布")
    return {"success": True, "data": result}


@router.websocket("/public/{scene_id}/ws")
async def public_scene_ws(
    websocket: WebSocket,
    scene_id: str,
    token: Optional[str] = Query(default=None),
    db: AsyncSession = Depends(get_db),
):
    """已发布场景数据面板实时推送（匿名；协议对齐 /dashboard/ws）。

    握手：场景已发布 + publish_token 匹配（设置后）才 accept；
    协议：客户端 `{action:"subscribe", panel_ids:[...]}`（白名单过滤，上限 12）/
    `{action:"ping"}`；服务端每 2s 对订阅面板推 `{type:"frame", panel_id, data}`。
    """
    try:
        ctx = await svc.get_public_ws_context(db, scene_id, token)
    except HTTPException:
        await websocket.close(code=4403)
        return
    if ctx is None:
        await websocket.close(code=4404)
        return

    await websocket.accept()
    subscribed: list[str] = []
    pump_task: Optional[asyncio.Task] = None

    async def pump() -> None:
        """每 2s 轮询全部订阅面板并推送（单面板异常不中断整泵）。"""
        while True:
            await asyncio.sleep(2)
            for pid in subscribed:
                try:
                    frame = await svc.get_public_panel_frame(db, scene_id, pid, token)
                except Exception as e:  # noqa: BLE001 —— 单面板失败推错误帧
                    logger.warning(f"[ScenesWS] 面板取帧失败 scene={scene_id} panel={pid}: {e}")
                    frame = None
                if frame is not None:
                    try:
                        await websocket.send_json({"type": "frame", "panel_id": pid, "data": frame})
                    except Exception:  # noqa: BLE001 —— 发送失败即退出泵
                        return

    try:
        while True:
            try:
                msg = await websocket.receive_json()
            except WebSocketDisconnect:
                # ★ 客户端已断开：必须**原样上抛**交给外层收尾。
                #   它也是 Exception 子类——若被下面的「非 JSON 帧」兜底吞掉，
                #   循环会再次 receive() 永久阻塞（僵尸循环）：生产上空转并发噪声、
                #   测试里 TestClient 会话关闭死锁（2026-09-19 实测）。
                raise
            except Exception:  # noqa: BLE001 —— 非 JSON 帧：提示后继续
                await websocket.send_json({"type": "error", "error": "消息必须是 JSON"})
                continue

            action = (msg or {}).get("action")
            if action == "ping":
                await websocket.send_json({"type": "pong"})
                continue

            if action == "subscribe":
                valid, rejected = svc.filter_panel_ids(
                    [{"id": pid} for pid in ctx["panel_ids"]],
                    list(msg.get("panel_ids") or []),
                )
                subscribed.clear()
                subscribed.extend(valid[:12])   # 对齐后端 MAX_SCENE_PANELS 上限
                if pump_task is None and subscribed:
                    pump_task = asyncio.create_task(pump())
                await websocket.send_json({
                    "type": "subscribed", "panel_ids": list(subscribed), "rejected": rejected,
                })
    except WebSocketDisconnect:
        pass
    finally:
        if pump_task is not None:
            pump_task.cancel()


@router.get(
    "/{scene_id}", response_model=SceneDocumentResponse, summary="取场景文档"
)
async def get_scene_document(
    scene_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    doc = await svc.get_document(db, current_user, scene_id)
    return {"success": True, "data": doc, "version": doc.get("version")}


@router.put(
    "/{scene_id}", response_model=SceneDocumentResponse, summary="整集保存（乐观锁）"
)
async def save_scene_document(
    scene_id: str,
    payload: SceneSave,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """整集保存。带 `version` 走 CAS（冲突 409）；不带则强制覆盖。"""
    doc = await svc.save_scene(db, current_user, scene_id, payload)
    return {"success": True, "data": doc, "version": doc.get("version")}


@router.delete("/{scene_id}", status_code=status.HTTP_204_NO_CONTENT, summary="软删场景")
async def delete_scene(
    scene_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    await svc.delete_scene(db, current_user, scene_id)
    return Response(status_code=status.HTTP_204_NO_CONTENT)


@router.post(
    "/{scene_id}/publish", response_model=ScenePublishResponse, summary="发布场景"
)
async def publish_scene(
    scene_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """生成 Manifest v3 快照并置为已发布。存在阻断级问题 → 400（含具体原因）。"""
    result: Dict[str, Any] = await svc.publish_scene(db, current_user, scene_id)
    return {
        "success": True,
        "message": "已发布，前台展厅可读取该版本",
        **result,
    }


@router.get(
    "/{scene_id}/manifest",
    response_model=SceneManifestResponse,
    summary="实时清单（编辑器预览，含未发布草稿）",
)
async def get_live_manifest(
    scene_id: str,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    result = await svc.get_live_manifest(db, current_user, scene_id)
    return {"success": True, **result}
