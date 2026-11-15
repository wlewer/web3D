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

from fastapi import (APIRouter, BackgroundTasks, Depends, File, HTTPException, Query,
                     Request, Response, UploadFile, WebSocket, WebSocketDisconnect, status)
from fastapi.responses import StreamingResponse
from starlette.background import BackgroundTask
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
from app.services.media_faststart import ensure_web_codec
from app.services.rate_limit import AUDIO_WARM_LIMITER, PANEL_RATE_LIMITER
from app.services.audio_guide import collect_speech_texts, warm_texts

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


@router.post("/note-video", summary="上传视频屏片源（MP4/WebM，≤200MB）")
async def upload_note_video(
    file: UploadFile = File(..., description="视频屏片源（MP4/WebM，≤200MB）"),
    current_user: User = Depends(get_current_user),
):
    """
    上传视频屏片源 → 落 `backend/static/scene-notes/`，返回 `/app/scene-notes/<uuid>.<ext>`。

    ★ 与 note-image 同目录同范式，两处差异（2026-09-22 用户定稿「视频也可以上传」）：
      - 体积大 → **分块写盘**（1MB 流式，不整读进内存），超限即删半成品；
      - 仅 MP4/WebM（`<video>` 全平台免转码直接播；MOV/AVI 兼容性参差拒收）。
      需登录（与 scenes 其它写操作一致）。
    """
    try:
        allowed = {"video/mp4", "video/webm"}
        if file.content_type not in allowed:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"仅支持 MP4 / WebM 视频（收到 {file.content_type}）",
            )
        ext = os.path.splitext(file.filename or "clip.mp4")[1].lower()
        if ext not in {".mp4", ".webm"}:
            ext = ".mp4" if file.content_type == "video/mp4" else ".webm"
        static_dir = BACKEND_DIR / "static" / "scene-notes"
        static_dir.mkdir(parents=True, exist_ok=True)
        filename = f"{uuid.uuid4().hex}{ext}"
        total = 0
        limit = 200 * 1024 * 1024
        with open(static_dir / filename, "wb") as fh:
            while True:
                chunk = await file.read(1024 * 1024)
                if not chunk:
                    break
                total += len(chunk)
                if total > limit:
                    fh.close()
                    (static_dir / filename).unlink(missing_ok=True)   # 半成品即删，不留垃圾
                    raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="视频不能超过 200MB")
                fh.write(chunk)
        url = f"/app/scene-notes/{filename}"
        # ★ 上传预处理（2026-10-01 修复「视频屏切换老卡」两连根因）：
        #   HEVC 等非通用编码 → 自动转码 H.264（Chrome 仅硬解 HEVC，每次起播/切点
        #   重初始化解码器 = 切换卡顿）；H.264 → faststart 重封装（moov 前置修 seek 卡）。
        #   走线程池不阻塞事件循环；失败保留原片永不阻断上传。
        try:
            await asyncio.to_thread(ensure_web_codec, static_dir / filename)
        except Exception as e:  # noqa: BLE001
            logger.warning(f"[ScenesAPI] 上传预处理异常（保留原片）: {e}")
        logger.info(f"[ScenesAPI] 视频片源已上传 user={current_user.id}: {url} ({total // 1048576}MB)")
        return {"success": True, "url": url}
    except HTTPException:
        raise
    except Exception as e:  # noqa: BLE001
        logger.error(f"[ScenesAPI] 视频片源上传失败: {e}")
        raise HTTPException(status_code=status.HTTP_500_INTERNAL_SERVER_ERROR, detail=f"上传失败: {e}")


# ---------------------------------------------------------------------------
# 跨域媒体代理（2026-09-22 用户定稿「百度外链播放也应该支持」）
# ---------------------------------------------------------------------------
# 3D 贴图管线（canvas → WebGL）要求媒体同源/CORS 干净：绝大多数外链图床/视频 CDN
# 不回 Access-Control-Allow-Origin → 图片 onerror、视频黑屏。本端点把任意 http(s)
# 媒体**同源流式转发**：贴片经 /scenes/media-proxy 拉流，跨域问题从机制上消失。
# 关键设计：
#   · Range 透传（视频 seek 必需）：客户端 Range → 上游，206/Content-Range 原样回传；
#   · 匿名可读（发布展厅无登录）；SSRF 防护：仅 http/https + 私网/localhost 黑名单；
#   · 流式转发不落盘；上游连接用 BackgroundTask 收尾（响应结束后释放）。
def _ssrf_guard(raw_url: str) -> str:
    """
    仅放行公网 http/https（防内网探测/文件协议）。

    ★ 2026-09-23 质量审加固（两处旧洞）：
      ① 旧实现用 `host.startswith(前缀)` 黑名单——漏掉整个 172.16-31/12 私网段，
         且挡不住十进制/八进制 IP 变体；改用 **ipaddress 标准库**对 IP 字面量做
         is_private / is_loopback / is_link_local / is_reserved / is_multicast 判定。
      ② `follow_redirects=True` 时上游可 302 到内网绕过本守卫——调用方必须对
         **重定向后的最终 URL 复查**（见 media_proxy 的落地校验）。
      域名类主机（非 IP 字面量）不做 DNS 解析（同步解析会阻塞事件循环），
      残余风险由「最终 URL 复查 + 仅媒体 GET」收敛。
    """
    import ipaddress
    from urllib.parse import urlparse
    try:
        u = urlparse(raw_url)
    except Exception:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="非法 URL")
    if u.scheme not in ("http", "https") or not u.hostname:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="仅支持 http/https 外链")
    host = (u.hostname or "").strip("[]").lower()
    if host == "localhost" or host.endswith(".local") or host.endswith(".internal"):
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="不允许访问内网地址")
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast or ip.is_unspecified:
            raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="不允许访问内网地址")
    except ValueError:
        pass   # 非 IP 字面量（普通域名）：放行，交给最终 URL 复查兜底
    return raw_url


@router.get("/media-proxy", summary="跨域媒体同源代理（视频/图片外链 → 流式转发，匿名可读）")
async def media_proxy(
    request: Request,
    url: str = Query(..., description="上游媒体直链（http/https）"),
):
    """外链媒体 → 同源流式转发。Range 透传（视频拖动进度条必需），上游 403/404 原样透传。"""
    import httpx

    target = _ssrf_guard(url)
    upstream_headers: Dict[str, str] = {"User-Agent": "Mozilla/5.0 (Web3D-MediaProxy)"}
    rng = request.headers.get("range")
    if rng:
        upstream_headers["Range"] = rng

    # ★ 2026-11-09 修复「外链媒体恒 500」：
    #   本机 NO_PROXY 含 `[::1]`（IPv6 方括号写法），httpx 0.26 的 URLPattern 解析该串会抛
    #   `InvalidURL: Invalid port ':1]'` —— 而它在 AsyncClient **构造期**就解析环境代理，
    #   于是**每一次**代理请求都 500（表现：外链图片/视频全黑，日志里却只有 "Internal Server Error"）。
    #   trust_env=False：媒体代理只走直连，既绕开这条环境坑，也顺手去掉"环境代理被当成跳板"的 SSRF 面。
    client = httpx.AsyncClient(
        follow_redirects=True,
        timeout=httpx.Timeout(30.0, read=60.0),
        trust_env=False,
    )
    try:
        upstream = client.build_request("GET", target, headers=upstream_headers)   # 同步：只构建请求对象
        resp = await client.send(upstream, stream=True)
    except httpx.HTTPError as e:
        await client.aclose()
        logger.warning(f"[ScenesAPI] 媒体代理上游失败 url={url[:120]}: {e}")
        raise HTTPException(status_code=status.HTTP_502_BAD_GATEWAY, detail=f"上游拉取失败: {e}")
    # ★ 重定向复查（2026-09-23 SSRF 加固）：follow_redirects 后最终地址可能是内网——
    #   必须对 `str(resp.url)` 再过一次守卫，命中即中止并释放上游连接。
    try:
        _ssrf_guard(str(resp.url))
    except HTTPException as e:
        await resp.aclose()
        await client.aclose()
        logger.warning(f"[ScenesAPI] 媒体代理重定向到受限地址，已中止: {resp.url}")
        raise e

    # ★ 只透传「续传/缓存」相关头：
    #   content-type 交给 media_type（避免与 StreamingResponse 自己算的重复）；
    #   content-length 必须丢掉 —— 上游若 gzip，httpx 已解压，长度会大于原始值，客户端会截断/挂起。
    passthrough = {}
    for h in ("content-range", "accept-ranges", "last-modified", "etag"):
        v = resp.headers.get(h)
        if v:
            passthrough[h] = v

    async def _stream():
        try:
            async for chunk in resp.aiter_raw():
                yield chunk
        finally:
            await resp.aclose()
            await client.aclose()

    return StreamingResponse(
        _stream(),
        status_code=resp.status_code,
        media_type=resp.headers.get("content-type", "application/octet-stream"),
        headers=passthrough,
        background=BackgroundTask(lambda: None),
    )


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


@router.post(
    "/{scene_id}/audio-guide/warm",
    summary="语音导览音频预热（编辑器打开发布弹窗时调用）",
)
async def warm_audio_guide(
    scene_id: str,
    background_tasks: BackgroundTasks,
    db: AsyncSession = Depends(get_db),
    current_user: User = Depends(get_current_user),
):
    """
    后台异步合成语音导览音频（edge-tts），**立即返回，绝不阻塞发布弹窗**。

    ★ 语义（设计 §4.1 两段式）：
      1. 编辑器打开发布弹窗时调用本端点 → 后台预热合成；
      2. 用户确认发布时 `publish` 只做**缓存命中检查**，命中即出 `audioUrl`。

    未命中 ⇒ 该条**不出键**（前台自动降级为「无按钮」），**发布绝不 await 合成、绝不失败**。
    预热只是「尽量提前备好」：失败、超时、未调用本端点，都不影响发布成功。
    """
    # ★ 出网节流（每用户 30 次/分钟）：本端点每次未命中都要调 TTS，必须自我保护。
    #   超限 429 会被前端 warmAudioGuide 静默吞掉 ⇒ **发布流程完全不受影响**。
    if not AUDIO_WARM_LIMITER.hit(f"aw:{getattr(current_user, 'id', 'anon')}"):
        raise HTTPException(status_code=429, detail="语音预热过于频繁，请稍后再试（不影响发布）")
    result = await svc.get_live_manifest(db, current_user, scene_id)
    texts = collect_speech_texts(result.get("data") or {})
    if texts:
        background_tasks.add_task(warm_texts, texts)
    return {
        "success": True,
        "warming": len(texts),
        "message": "语音导览预热已提交（异步执行，不阻塞发布）",
    }
