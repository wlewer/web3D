"""
Web3D Backend - 应用入口
FastAPI application entry point
"""
from fastapi import FastAPI
from fastapi.responses import RedirectResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from loguru import logger
import inspect
import os
import uuid
import asyncio
from datetime import datetime

from dotenv import load_dotenv
load_dotenv()  # 加载 backend/.env，确保 OPENSPLAT_REAL 等变量生效

from app.config import settings
from app.database import engine, Base
from app.api.v1 import auth, users, models, templates, generation, experimental, quota, website, tenants, model_pipeline, pages, supersplat, model_convert, img2threejs
from app.api.v1 import render_engines as render_engines_router
from app.api.v1 import official_repos as official_repos_router
from app.api.v1 import audit_logs as audit_logs_router
from app.services import component_tech_docs as _component_tech_docs
from sqlalchemy import text as sa_text
from app.api.v1 import settings as settings_router
from app.api.v1 import effects as effects_router
from app.api.v1 import system as system_router
from app.api.v1 import platform_health as platform_health_router
from app.api.v1 import db_migrate as db_migrate_router
from app.api.v1 import ops as ops_router
from app.api.v1 import dev_knowledge as dev_knowledge_router
from app.api.v1 import change_gate as change_gate_router
from app.api.v1 import preview as preview_router
from app.api.v1 import model_categories as model_categories_router
# ★ 模板库 · 成套模板包（海报/视频/展签/大屏）—— JSON 存储，零新表
from app.api.v1 import template_packs as template_packs_router
# ★ 面板模板（2D 规范面板 / 3D 世界展签共用内核）：后台「面板管理」唯一数据源。
#   这个 router 曾经写好却没挂到应用上 —— 前端页签再在，GET /panel-templates 也是 404。
from app.api.v1 import panel_templates as panel_templates_router
from app.api.v1 import orbit_capture as orbit_capture_router
from app.api.v1 import stage_jobs as stage_jobs_router
from app.core.redis_client import get_redis_manager
from app.core.task_store import RedisTaskStore, MemoryTaskStore, set_task_store
from app.core.rate_limiter import setup_rate_limiting
from app.utils.model_path import get_project_root
from app.core.tenant_middleware import TenantResolverMiddleware
from app.core.tenant_filter import install_tenant_filter
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response


# ============================================================================
# /static-models 安全白名单中间件（★ 高频踩坑点，务必理解后再改）
# ----------------------------------------------------------------------------
# 背景：整个项目根目录 models/ 被挂载到 URL 前缀 /static-models（见下方 mount）。
#       models/ 里除了成品 PLY，还含大量训练中间产物：
#         models/opensplat/_work_<uid>/nerf_project/images/*.jpg  ← 用户原始上传图
#         models/opensplat/_work_<uid>/nerf_project/sparse/0/      ← COLMAP 相机/点云
#      若不限制扩展名，任何人拼 URL 就能下载别人的原图（隐私泄露）。
#
# 因此：本中间件只放行 3D 模型二进制，其余一律 404。
#   ✅ 放行：.ply .splat .spz .sog .glb .gltf .obj .fbx .stl .drc .bin
#   ❌ 拦截：.json（含 meta.json）、.jpg/.png（原图）、目录浏览、_work_ 目录等
#
# ⚠️ 重要推论（2026-08-09 确认）：
#    - meta.json / lod-meta.json / *.webp 纹理【无法】经 /static-models 直接访问，
#      必须通过后端 API（sog_service / models.py 导入接口）读取或代理。
#    - 这正是"流式模型"必须走专用 API 而非裸 URL 的原因。
# ============================================================================
_STATIC_MODELS_ALLOWED_EXTS = {
    '.ply', '.splat', '.spz', '.sog', '.glb', '.gltf', '.obj', '.fbx', '.stl', '.drc', '.bin',
}


# ★ 流式渲染必需：这些子目录下的 meta.json 是合法的流式索引（描述 webp 分片布局），
#   不含敏感信息，必须放行，否则 SuperSplat 引擎拉到空响应 → 黑屏。
#   其余 _work_*/原图/其它 .json 仍按白名单拦截。
# ★ 行走模式必需（2026-10-29）：scene.voxel.json 是碰撞体元数据（splat-transform
#   --voxel-carve 产物，只描述体素网格尺寸/边界，无任何用户原始素材），也必须放行，
#   否则引擎 VoxelCollision 加载失败 ⇒ walkAllowed 恒 false ⇒ 行走按钮永不出现。
_STATIC_MODELS_JSON_ALLOWED_PREFIXES = (
    '/static-models/converted/',
    '/static-models/supersplat/',
)


class StaticModelsGuardMiddleware(BaseHTTPMiddleware):
    """/static-models 扩展名白名单：仅放行 3D 模型文件，拦截图片/_work_ 目录等。

    例外：converted/ 与 supersplat/ 子目录下的 meta.json 与 .webp 分片是流式渲染必需的
    资源（meta.json 描述布局，webp 是 SOG 纹理分片），必须放行，否则 SuperSplat 引擎
    报 'Unexpected end of JSON input' 或 404 导致黑屏。
    原始上传图在 opensplat/_work_*/images/ 下（路径不含 converted/ 或 supersplat/），
    故放行这两个前缀不会泄露用户原图。
    """

    async def dispatch(self, request, call_next):
        path = request.url.path
        if path.startswith('/static-models'):
            ext = os.path.splitext(path)[1].lower()
            if ext not in _STATIC_MODELS_ALLOWED_EXTS:
                in_allowed_prefix = any(
                    path.startswith(p) for p in _STATIC_MODELS_JSON_ALLOWED_PREFIXES
                )
                if in_allowed_prefix:
                    fname = os.path.basename(path).lower()
                    # 放行 meta.json（流式索引）、lod-meta.json（多 LOD 流式索引，
                    #   2026-10-07 StreamedSOG 方案）与 .webp（SOG 纹理分片）
                    # ★ 2026-10-29：放行 scene.voxel.json（碰撞体元数据，splat-transform
                    #   --voxel-carve 产物）。引擎行走模式 = 碰撞体(?collision=) + 场景水平
                    #   ≥5m 两个门槛；此前该 json 被此白名单拦成 404 ⇒ VoxelCollision 加载
                    #   失败 ⇒ walkAllowed 恒 false ⇒ 行走按钮永不出现。只放行这一个固定文件名，
                    #   其它 .json（含原图目录产物）仍 404，泄露面不变。
                    if ext == '.json' and fname in ('meta.json', 'lod-meta.json', 'scene.voxel.json'):
                        pass  # 放行
                    elif ext == '.webp':
                        pass  # 放行流式纹理分片
                    else:
                        return Response(status_code=404)
                else:
                    # 非模型文件（含 _work_* 原始图片、其它 .json、目录浏览）→ 拒绝
                    return Response(status_code=404)
        return await call_next(request)


class SelectiveGZipMiddleware:
    """只为【文本型静态资源】开 gzip（★ 小程序 web-view 首屏 3.5MB 脚本的瓶颈）。

    为什么不用原生 GZipMiddleware：
      它对所有响应一视同仁，会把 .ply/.spz/.sog/.glb/.webp 这类【已经是压缩格式或
      二进制大型模型】也拿去压一遍 —— 几百 MB 文件白烧 CPU 且内存翻倍，得不偿失。
    因此这里做三重门禁：
      1) 路径必须在 _GZIP_PATH_PREFIXES 内（目前只有 /app：前端 dist + viewer26 引擎）
      2) 扩展名必须在 _GZIP_EXTS 内（js/css/html/json/svg/txt…）
      3) 响应必须是 200、无 Content-Range（206 不压）、无既有 Content-Encoding
    另外：压缩后若反而更大（极小文件），则原样透传。
    """

    # ★ 2026-11-21：API JSON 也压缩（/api/v1/models/public 221KB → 实测约 30KB）；
    #   非 JSON（SSE/二进制下载）在响应头阶段再放行，绝不压。
    _GZIP_PATH_PREFIXES = ('/app/', '/api/')
    _GZIP_EXTS = {'.js', '.mjs', '.css', '.html', '.htm', '.json', '.svg', '.txt', '.xml', '.md'}

    def __init__(self, app, minimum_size: int = 1024, compresslevel: int = 6):
        self.app = app
        self.minimum_size = minimum_size
        self.compresslevel = compresslevel

    @classmethod
    def _worth_trying(cls, scope) -> bool:
        path = scope.get('path') or ''
        if not any(path.startswith(p) for p in cls._GZIP_PATH_PREFIXES):
            return False
        # /app/ 静态仍按扩展名门禁；/api/ 的 JSON 无扩展名，改由响应 content-type 判定
        if path.startswith('/app/') and os.path.splitext(path)[1].lower() not in cls._GZIP_EXTS:
            return False
        try:
            from starlette.datastructures import Headers as _H
            ae = _H(scope=scope).get('accept-encoding', '') or ''
        except Exception:  # noqa: BLE001
            return False
        return 'gzip' in ae.lower()

    async def __call__(self, scope, receive, send):
        if scope.get('type') != 'http' or not self._worth_trying(scope):
            await self.app(scope, receive, send)
            return

        from starlette.datastructures import Headers as _Headers
        import gzip as _gzip

        pending_start = {}
        chunks = []
        active = False
        api_json_only = (scope.get('path') or '').startswith('/api/')

        async def wrapped_send(message):
            nonlocal active
            mtype = message.get('type')

            if mtype == 'http.response.start':
                hdrs = _Headers(raw=message.get('headers') or [])
                if (
                    message.get('status', 200) == 200
                    and not hdrs.get('content-encoding')
                    and not hdrs.get('content-range')
                ):
                    if api_json_only:
                        _ct = (hdrs.get('content-type') or '').lower()
                        if not _ct.startswith('application/json'):
                            # SSE / 文件下载 / 二进制：绝不压缩
                            active = False
                            await send(message)
                            return
                    active = True
                    pending_start.clear()
                    pending_start.update(message)
                    return  # 先扣住，等 body 收完再决定压不压
                active = False
                await send(message)
                return

            if mtype == 'http.response.body':
                if not active:
                    await send(message)
                    return
                body = message.get('body') or b''
                if body:
                    chunks.append(body)
                if message.get('more_body'):
                    return  # 继续攒

                raw = b''.join(chunks)
                out = None
                if len(raw) >= self.minimum_size:
                    try:
                        out = _gzip.compress(raw, self.compresslevel)
                    except Exception:  # noqa: BLE001
                        out = None
                if out is not None and len(out) < len(raw):
                    new_headers = [
                        (k, v) for k, v in (_Headers(raw=pending_start.get('headers') or [])).items()
                        if k.lower() not in ('content-length', 'content-encoding')
                    ]
                    new_headers.append(('content-encoding', 'gzip'))
                    new_headers.append(('vary', 'Accept-Encoding'))
                    new_headers.append(('content-length', str(len(out))))
                    await send({
                        'type': 'http.response.start',
                        'status': pending_start.get('status', 200),
                        'headers': _Headers(headers={k: v for k, v in new_headers}).raw,
                    })
                    await send({'type': 'http.response.body', 'body': out, 'more_body': False})
                else:
                    # 不划算（太小 / 压完更大）→ 原样透传
                    await send(pending_start)
                    await send({'type': 'http.response.body', 'body': raw, 'more_body': False})
                return

            await send(message)

        await self.app(scope, receive, wrapped_send)


async def _ensure_streaming_format_constraint(session) -> None:
    """
    SQLite 迁移: 确保 models_3d 表的 format CHECK 约束包含 'streaming'。
    由于 SQLite 不支持 ALTER TABLE ... ADD CONSTRAINT，使用 PRAGMA writable_schema 直接修改 sqlite_master。
    跳过无法继续的异常.
    """
    db_url = str(engine.url)
    if 'sqlite' not in db_url:
        return  # PostgreSQL 等使用 ALTER TYPE ... ADD VALUE，暂不在此处理

    try:
        result = await session.execute(sa_text(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='models_3d'"
        ))
        row = result.fetchone()
        if not row or not row[0]:
            return  # 表尚未创建

        sql: str = row[0]
        if "'streaming'" in sql:
            return  # 已迁移

        old_enum = "'glb', 'gltf', 'fbx', 'obj', 'ply', 'splat', 'stl', 'spz', 'sog', 'compressed.ply'"
        new_enum = old_enum + ", 'streaming'"
        if old_enum not in sql:
            logger.warning("[Migration] Cannot find old format ENUM in table DDL, skipping")
            return

        updated_sql = sql.replace(old_enum, new_enum)
        await session.execute(sa_text("PRAGMA writable_schema=1"))
        await session.execute(
            sa_text("UPDATE sqlite_master SET sql=:new_sql WHERE type='table' AND name='models_3d'"),
            {"new_sql": updated_sql}
        )
        await session.execute(sa_text("PRAGMA writable_schema=0"))
        await session.execute(sa_text("PRAGMA schema_version=0"))
        await session.commit()
        logger.info("[Migration] ✓ 'streaming' added to models_3d format CHECK constraint")
    except Exception:
        # writable_schema 可能在较新 SQLite 版本中被限制，回滚后不阻碍启动
        await session.rollback()
        logger.warning("[Migration] Failed to add 'streaming' via writable_schema; import may fail for streaming format")



def _install_asyncio_error_capture() -> None:
    """把 asyncio 里"没人 await"的任务异常也收进总控台。

    运行时对应面：项目已有 `unawaited_coroutine` 静态检查（源码级），
    这里补上"真的炸了但没人接"的情况（典型：asyncio.create_task 后丢引用）。
    采集失败绝不影响事件循环：异常处理器里全部 try/except，最后仍交回原处理器。
    """
    try:
        loop = asyncio.get_running_loop()
        prev = loop.get_exception_handler()

        def _handler(loop_, context):  # noqa: ANN001
            try:
                import traceback as _tb
                from app.services import frontend_errors as _fe
                exc = context.get("exception")
                if exc is not None and _fe.is_noise_exception(exc):
                    return
                msg = context.get("message") or (f"{type(exc).__name__}: {exc}" if exc else "unknown")
                stack = "".join(_tb.format_exception(type(exc), exc, exc.__traceback__)) if exc else ""
                _fe.capture_backend("task", f"asyncio: {msg}", stack=stack, route="asyncio")
            except Exception:  # noqa: BLE001
                pass
            try:
                (prev or loop_.default_exception_handler)(loop_, context)
            except Exception:  # noqa: BLE001
                pass

        loop.set_exception_handler(_handler)
        logger.info("[Startup] asyncio 异常采集已启用（无人 await 的任务异常进总控台）")
    except Exception as e:  # noqa: BLE001
        logger.warning(f"[Startup] asyncio 异常采集启用失败：{e}")


def create_application() -> FastAPI:
    """创建FastAPI应用实例"""
    
    application = FastAPI(
        title=settings.APP_NAME,
        version=settings.APP_VERSION,
        description="Web3D Platform API - 3D模型生成与管理平台",
        docs_url="/docs" if settings.DEBUG else None,
        redoc_url="/redoc" if settings.DEBUG else None,
        # 关闭尾斜杠重定向，防止 axios 跟随 307 时丢失 Authorization header
        redirect_slashes=False,
    )
    
    # ★ 后端固定文案 i18n（2026-11-10）：在响应出口统一按 Accept-Language / ?lang= 翻译
    #   HTTPException.detail —— 真源 backend/app/locales/zh-CN.json，译文 {en-US,ja-JP,ko-KR}.json
    #   全是本地文件（运行时零 API 依赖）；未命中回落中文；i18n 自身异常绝不影响业务响应。
    from fastapi.responses import JSONResponse as _JSONResponse
    from starlette.exceptions import HTTPException as _StarletteHTTPException
    from app.core.i18n import normalize_lang as _normalize_lang, translate_detail as _translate_detail

    @application.exception_handler(_StarletteHTTPException)
    async def _i18n_http_exception_handler(request, exc):  # noqa: ANN001
        try:
            # 优先级：?lang= 显式指定 > Accept-Language > 默认中文
            lang = _normalize_lang(request.query_params.get("lang") or request.headers.get("accept-language"))
            detail = _translate_detail(exc.detail, lang)
        except Exception:  # noqa: BLE001
            detail = exc.detail
        # ★ 5xx 视为"代码级故障"，进总控台（4xx 是业务语义，不采）
        try:
            if int(getattr(exc, "status_code", 0) or 0) >= 500:
                from app.services import frontend_errors as _fe
                _fe.capture_backend(
                    "backend",
                    f"{request.method} {request.url.path} → HTTP {exc.status_code}: {exc.detail}",
                    route=request.url.path,
                )
        except Exception:  # noqa: BLE001 —— 采集失败不影响响应
            pass
        return _JSONResponse(
            status_code=exc.status_code,
            content={"detail": detail},
            headers=getattr(exc, "headers", None),
        )

    @application.exception_handler(Exception)
    async def _unhandled_exception_handler(request, exc):  # noqa: ANN001
        """未捕获异常兜底：记进总控台（指纹归并），对外仍只回 500，不泄露堆栈。

        ★ 客户端断开类异常（No response returned / ConnectionReset / Cancelled）**不算服务端故障**：
          用户关掉页面就能制造它们，采了只会把巡检刷黄（实测踩过 5 条假异常）。
        """
        try:
            from app.services import frontend_errors as _fe
            noisy = _fe.is_noise_exception(exc)
        except Exception:  # noqa: BLE001
            noisy = False
        if noisy:
            logger.debug("Client disconnected: %s %s (%s)", request.method, request.url.path, type(exc).__name__)
            return _JSONResponse(status_code=499, content={"detail": "Client Closed Request"})
        try:
            import traceback as _tb
            from app.services import frontend_errors as _fe
            _fe.capture_backend(
                "backend",
                f"{request.method} {request.url.path} → {type(exc).__name__}: {exc}",
                stack=_tb.format_exc(), route=request.url.path,
                component=type(exc).__name__,
            )
        except Exception:  # noqa: BLE001
            pass
        logger.exception("Unhandled exception: %s %s", request.method, request.url.path)
        return _JSONResponse(status_code=500, content={"detail": "Internal Server Error"})

    # ★ 慢请求采集（性能问题也要能被总控台看见）：阈值 SLOW_REQ_MS，默认 3000ms
    #   只记 /api/ 下的非 OPTIONS 请求；与异常采集共用同一张表（kind=perf），做指纹归并。
    @application.middleware("http")
    async def _slow_request_recorder(request, call_next):  # noqa: ANN001
        import time as _t
        _t0 = _t.perf_counter()
        response = await call_next(request)
        try:
            _ms = int((_t.perf_counter() - _t0) * 1000)
            _limit = int(os.getenv("SLOW_REQ_MS", "3000") or 3000)
            _path = request.url.path
            # 排除上报接口自身：否则"采集慢 → 再采集"会自激增噪（实测 report 自己被记了 20s+）
            if (_ms >= _limit and request.method.upper() != "OPTIONS"
                    and _path.startswith("/api/")
                    and not _path.startswith("/api/v1/system/errors")):
                from app.services import frontend_errors as _fe
                _fe.capture_perf(request.method, _path, _ms, source="backend")
        except Exception:  # noqa: BLE001 —— 采集失败绝不影响响应
            pass
        return response

    # 先注册API路由（确保优先级高于静态文件）
    application.include_router(auth.router, prefix="/api/v1/auth", tags=["认证"])
    application.include_router(users.router, prefix="/api/v1/users", tags=["用户"])
    application.include_router(models.router, prefix="/api/v1/models", tags=["3D模型"])
    application.include_router(model_categories_router.router, prefix="/api/v1", tags=["模型类型字典"])
    application.include_router(templates.router, prefix="/api/v1/templates", tags=["模板"])
    # 模板库 · 成套模板包（海报/视频/展签/大屏）—— 后台维护、编辑器动态调用
    application.include_router(template_packs_router.router, prefix="/api/v1", tags=["模板库"])
    # 面板模板（router 自带 /panel-templates 前缀）
    application.include_router(panel_templates_router.router, prefix="/api/v1", tags=["面板模板"])
    application.include_router(generation.router, prefix="/api/v1", tags=["3D生成"])
    application.include_router(experimental.router, prefix="/api/v1", tags=["实验性功能"])
    application.include_router(quota.router, prefix="/api/v1", tags=["额度管理"])
    application.include_router(settings_router.router, prefix="/api/v1/settings", tags=["系统设置"])
    
    # SuperSplat 模型下载路由
    application.include_router(supersplat.router, prefix="/api/v1/settings", tags=["SuperSplat下载"])
    
    # 模型格式转换路由
    application.include_router(model_convert.router, prefix="/api/v1/settings", tags=["模型转换"])
    application.include_router(img2threejs.router, prefix="/api/v1", tags=["Img2ThreeJS"])
    
    # 租户管理路由（仅平台管理员）
    application.include_router(tenants.router, prefix="/api/v1/tenants", tags=["租户管理"])
    
    # 模型优化管线路由
    application.include_router(model_pipeline.router, prefix="/api/v1/models", tags=["模型优化"])

    # 页面搭建器路由
    application.include_router(pages.router, prefix="/api/v1/pages", tags=["页面搭建器"])
    
    # 官网模板系统路由
    application.include_router(website.nav_router, prefix="/api/v1")
    application.include_router(website.template_router, prefix="/api/v1")
    application.include_router(website.component_router, prefix="/api/v1")
    application.include_router(website.public_router, prefix="/api/v1")
    
    # 模型预览数据（轻量点云，无认证）
    application.include_router(preview_router.router, prefix="/api/v1", tags=["模型预览"])
    
    # 系统状态/连通性测试（无认证）
    application.include_router(system_router.router, prefix="/api/v1/system", tags=["系统"])
    # 平台健康巡检（后台自动化）：巡检项注册表 / 只读巡检 / 三类安全自修 / 审计
    application.include_router(platform_health_router.router, prefix="/api/v1/system", tags=["平台健康巡检"])

    # 数据库迁移（SQLite -> PostgreSQL，仅管理员）
    application.include_router(db_migrate_router.router, prefix="/api/v1", tags=["数据库迁移"])

    # 运维中心（任务管理 / 运维管理：定时任务 + 一键打包 + 迁移/数据库状态）
    application.include_router(ops_router.router, prefix="/api/v1", tags=["运维中心"])
    application.include_router(dev_knowledge_router.router, prefix="/api/v1", tags=["开发经验与规范"])
    application.include_router(change_gate_router.router, prefix="/api/v1", tags=["变更闸门"])

    # 审计日志路由（仪表盘最近活动）
    application.include_router(audit_logs_router.router, prefix="/api/v1/audit-logs", tags=["审计日志"])

    # 渲染引擎插件化与版本控制（无认证，前端统一解析层消费）
    application.include_router(render_engines_router.router, prefix="/api/v1", tags=["渲染引擎"])

    # PlayCanvas 官方套件同步清单（引擎中心「官方套件」备份说明）
    application.include_router(official_repos_router.router, prefix="/api/v1", tags=["官方套件"])

    # 媒体处理路由（视频抽帧工具）
    from app.api.v1 import media as media_router
    application.include_router(media_router.router, prefix="/api/v1", tags=["媒体处理"])

    # Agent LLM 代理（DeepSeek/阿里 Function Calling 网关，前端智能体调用）
    from app.api.v1 import llm_agent as llm_agent_router
    application.include_router(llm_agent_router.router, prefix="/api/v1", tags=["Agent LLM 代理"])

    # LLM 模型配置（AI 助手多模型自建，Key 加密存储）
    from app.api.v1 import llm_models as llm_models_router
    application.include_router(llm_models_router.router, prefix="/api/v1", tags=["LLM 模型配置"])

    # 智能体工具调用审计（审计闭环：谁/在哪/调了什么/风险/耗时/是否降级）
    from app.api.v1 import agent_audit as agent_audit_router
    application.include_router(agent_audit_router.router, prefix="/api/v1", tags=["智能体审计"])

    # 领域知识卡（3D/4D 事实底座，供 kb.search 工具检索）
    from app.api.v1 import agent_kb as agent_kb_router
    application.include_router(agent_kb_router.router, prefix="/api/v1", tags=["领域知识卡"])

    # AI 会话记忆（会话/消息落库，供后台「AI管理 → 会话记忆」查看）
    from app.api.v1 import ai_memory as ai_memory_router
    application.include_router(ai_memory_router.router, prefix="/api/v1", tags=["AI会话记忆"])

    # 前端页面心跳（渲染进程崩溃检测；RESULT_CODE_KILLED 页内 JS 无法上报）
    from app.api.v1 import page_heartbeat as page_heartbeat_router
    application.include_router(page_heartbeat_router.router, prefix="/api/v1", tags=["页面心跳"])

    # 临时产物清理（多目录白名单：扫描 / 手动清理 / 按保留期自动清理）
    from app.api.v1 import temp_cleanup as temp_cleanup_router
    application.include_router(temp_cleanup_router.router, prefix="/api/v1", tags=["临时产物清理"])
    # 兼容旧接口（outputs-only），新页面统一走 /system/temp/*
    from app.api.v1 import outputs as outputs_router
    application.include_router(outputs_router.router, prefix="/api/v1", tags=["临时产物清理(旧)"])

    # 开源技术雷达（GitHub 3D/4D 前沿仓库 + 依赖版本追踪）
    from app.api.v1 import tech_radar as tech_radar_router
    application.include_router(tech_radar_router.router, prefix="/api/v1", tags=["开源技术雷达"])
    # L1-L4 视觉特效档案（只读解析；viewer m38 消费）
    application.include_router(effects_router.router, prefix="/api/v1", tags=["视觉特效"])

    # 智能体自我成长（经验库 / 改进提案 / 知识缺口）
    from app.api.v1 import agent_growth as agent_growth_router
    application.include_router(agent_growth_router.router, prefix="/api/v1", tags=["智能体成长"])

    # 前端运行时异常采集（全局感知：白屏/组件炸/未捕获 Promise → 总控台，供 error.recent 工具查询）
    from app.api.v1 import frontend_errors as frontend_errors_router
    application.include_router(frontend_errors_router.router, prefix="/api/v1", tags=["前端异常"])

    # 资源工具域网关（AI 调 CLI/API/SDK，安全沙箱 + 全量审计）
    from app.api.v1 import resource as resource_router
    application.include_router(resource_router.router, prefix="/api/v1", tags=["资源工具域"])

    # 数字孪生看板（园区 3DGS 看板数据源，可选鉴权）
    from app.api.v1 import dashboard as dashboard_router
    application.include_router(dashboard_router.router, prefix="/api/v1", tags=["数字孪生看板"])

    # 数据源管理（twin_datasources，全部需登录鉴权 + 归属隔离，config 加密脱敏）
    from app.api.v1 import datasources as datasources_router
    application.include_router(datasources_router.router, prefix="/api/v1", tags=["数据源管理"])

    # 看板布局持久化（dashboard_layouts，登录 + 归属隔离 + 乐观锁 CAS）
    from app.api.v1 import dashboard_layouts as dashboard_layouts_router
    application.include_router(dashboard_layouts_router.router, prefix="/api/v1", tags=["看板布局"])

    # 3D/4D 录制棚跨设备档案 + 用户状态（orbit_capture_*，登录 + 归属隔离 + CAS）
    application.include_router(orbit_capture_router.router, prefix="/api/v1", tags=["3D/4D 录制棚"])
    application.include_router(stage_jobs_router.router, prefix="/api/v1", tags=["数字舞台任务"])

    # 本地-远程同步端点（offline-first mobile sync，零破坏：仅新增）
    from app.api.v1 import sync as sync_router
    application.include_router(sync_router.router, prefix="/api/v1", tags=["数据同步"])

    # 3DGS 空间展厅：场景编排（scenes / 实例 / 标注索引；含匿名可读的已发布清单）
    from app.api.v1 import scenes as scenes_router
    application.include_router(scenes_router.router, prefix="/api/v1", tags=["展厅场景"])

    # ★ S3：4D 插件（web4d_plugin，独立 pip 包）—— 只挂 /api/v1/web4d/*，失败隔离。
    #   位置：全部宿主 router 之后、静态挂载之前。
    #   插件任何异常由 web4d_adapter.mount() 内部 try/except 兜住，绝不影响主站启动。
    try:
        from app.plugins import web4d_adapter
        web4d_adapter.mount(application)
    except Exception as _web4d_err:  # noqa: BLE001
        logger.exception("[web4d] 适配层导入失败（已忽略）: %s", _web4d_err)

    # 健康检查端点
    @application.get("/health")
    async def health_check():
        return {
            "status": "healthy",
            "version": settings.APP_VERSION,
            "environment": settings.ENVIRONMENT
        }
    
    # 根路径：显示服务信息并链接到文档
    @application.get("/")
    async def root():
        """
        根路径：返回Web3D Platform API服务信息
        访问 http://localhost:8000/docs 查看完整API文档
        """
        return {
            "service": settings.APP_NAME,
            "version": settings.APP_VERSION,
            "status": "running",
            "environment": settings.ENVIRONMENT,
            "docs": "/docs",
            "health": "/health",
            "admin_frontend": f"{settings.FRONTEND_URL}/admin/login",
            "message": "Web3D Platform API 服务正常运行中。请访问 /docs 查看API文档，或访问前端管理后台。"
        }
    
    # 根路径重定向到登录页
    @application.get("/login.html")
    async def redirect_to_login():
        return RedirectResponse(url="/app/login.html")
    
    # 管理后台根路径重定向
    @application.get("/admin")
    async def redirect_to_admin():
        return RedirectResponse(url="/app/login.html")
    
    # 配置CORS（合并默认白名单与生产追加来源，env: CORS_EXTRA_ORIGINS 可扩展，不破坏开发默认值）
    _cors_origins = list(settings.CORS_ORIGINS)
    if getattr(settings, "CORS_EXTRA_ORIGINS", None):
        _cors_origins = _cors_origins + list(settings.CORS_EXTRA_ORIGINS)
    application.add_middleware(
        CORSMiddleware,
        allow_origins=_cors_origins,
        # ★ 2026-10-13：追加「私网/本机来源」正则放行。手机端联调的本质就是从
        #   局域网 IP 打开页面（如 http://192.168.2.2:8080）再 fetch 电脑上的后端，
        #   这些 origin 不可能在白名单里穷举 ⇒ 此前一律被 CORS 拦下，前端表现为
        #   "Failed to fetch"（后端日志里连请求都没有，最难排查的一类）。
        #   只放行 RFC1918 私网 + loopback + Capacitor 自定义 scheme，生产公网域名
        #   不受影响（仍走 CORS_ORIGINS / CORS_EXTRA_ORIGINS 白名单）。
        allow_origin_regex=(
            r"^https?://(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+"
            r"|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+|192\.168\.\d+\.\d+)(:\d+)?$"
        ),
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    
    # 配置租户解析中间件（在CORS之后、限流之前）
    application.add_middleware(TenantResolverMiddleware)

    # ★ 商业级安全：/static-models 扩展名白名单（防 _work_* 原图泄露）
    application.add_middleware(StaticModelsGuardMiddleware)

    # ★ 文本型静态资源 gzip（小程序 web-view 首屏瓶颈：viewer26 = 29 个脚本约 3.5MB）
    #   只压 /app 下的 js/css/html/json…；模型二进制（ply/spz/sog/glb/webp）一律不压。
    application.add_middleware(SelectiveGZipMiddleware, minimum_size=1024, compresslevel=6)

    # ★ SuperSplat 编辑器强制协商缓存（仅 /app/supersplat/ 前缀，2026-11-04）
    #   背景：官方编辑器的 webp.wasm / webp.mjs / index.js **文件名不带内容哈希**，升级即同名覆盖。
    #   实测 2.32.5 → 3.7.0 的 static/lib/webp/webp.wasm 内容已变（md5 不同）；若浏览器复用了旧 wasm
    #   而 index.js 已是新版，WASM 版 libwebp 的 ABI 不匹配 → _webp_decode_rgba 恒返回 0 →
    #   编辑器对**任何模型**都报 "WebP decode failed while loading ..."（用户实测：徽标已是 v3.7.0
    #   却全部解码失败；全新浏览器配置无法复现 ⇒ 即旧资源复用的典型症状）。
    #   注：真正生效的修复在 FixedMimeStaticFiles._apply_model_headers（把 .wasm/.mjs 纳入 no-cache），
    #   见下方静态服务类；此处不额外挂全局中间件（避免包裹 SSE 流式接口）。
    
    # 配置限流中间件
    setup_rate_limiting(application)
    
    # 最后挂载静态文件到子路径（避免拦截API）
    static_dir = os.path.join(os.path.dirname(__file__), "..", "static")
    if os.path.exists(static_dir):
        # ★ v6: 自定义 StaticFiles 修正 3D 格式的 MIME（GLB/GLTF/SPZ/PLY/SPLAT）
        # ★ 2026-11-12：这里**不能用局部 import** —— 它会把 StaticFiles 变成整个函数的局部变量，
        #   而 static 目录不存在（如源码备份包未带 backend/static）时该分支被跳过，
        #   后续 `StaticFiles(...)` 直接 UnboundLocalError，后端起不来。模块顶部已 import。
        from starlette.responses import Response
        from starlette.exceptions import HTTPException as StarletteHTTPException
        import mimetypes

        # 补全 mimetypes 表
        mimetypes.add_type('model/gltf-binary', '.glb')
        mimetypes.add_type('model/gltf+json', '.gltf')
        mimetypes.add_type('application/octet-stream', '.spz')
        mimetypes.add_type('application/octet-stream', '.ply')
        mimetypes.add_type('application/octet-stream', '.splat')
        mimetypes.add_type('application/octet-stream', '.sog')
        mimetypes.add_type('application/octet-stream', '.ksplat')
        mimetypes.add_type('model/obj', '.obj')
        mimetypes.add_type('model/stl', '.stl')
        # 流式纹理需要正确 MIME
        mimetypes.add_type('image/webp', '.webp')
        mimetypes.add_type('application/json', '.json')
        mimetypes.add_type('application/wasm', '.wasm')

        class FixedMimeStaticFiles(StaticFiles):
            """修正 3D 模型文件的 MIME + 静态资源缓存优化 + HTTP Range(206)"""

            @staticmethod
            def _guess_mime(fp: str) -> str:
                mt, _ = mimetypes.guess_type(fp)
                return mt or 'application/octet-stream'

            @classmethod
            def _apply_model_headers(cls, resp: Response, fp: str) -> None:
                """3D 静态资源的 MIME 修正 + 分级缓存策略（file_response 与 Range 分支共用）"""
                resp.headers['content-type'] = cls._guess_mime(fp)
                resp.headers['Accept-Ranges'] = 'bytes'   # ★ 声明支持 Range（渐进采样探测用）
                ext = os.path.splitext(fp)[1].lower()
                # ★ 2026-11-09（用户：二次进入别重新下模型）：
                #   单文件高斯资产（ply/sog/splat/spz/ksplat）内容稳定、重导入通常换新路径，
                #   给 1 小时强缓存；瓦片 webp 与分块 meta.json 仍走 no-cache（它们会被原地覆盖，
                #   强缓存会导致"旧瓦片配新索引=彩虹噪点"，历史已踩过）。
                if ext in ('.ply', '.sog', '.splat', '.spz', '.ksplat'):
                    resp.headers['Cache-Control'] = 'public, max-age=3600'
                elif ext in ('.glb', '.gltf', '.webp', '.json'):
                    # ★ 2026-10-16 修正（实测踩坑）：模型资产（瓦片 webp / 分块 meta.json / 根索引
                    #   lod-meta.json）都会被「重导 LOD」**原地覆盖**（同名文件内容全变）。此前
                    #   webp/分块 meta 设 immutable 24h 强缓存，导致客户端拿旧纹理配新索引 →
                    #   彩虹噪点 + 反复校验失败闪烁（无痕模式正常实锤）。改协商缓存：
                    #   带 ETag/Last-Modified，命中即 304，正确性优先且开销极小。
                    resp.headers['Cache-Control'] = 'no-cache, must-revalidate'
                elif ext in ('.html', '.js', '.css', '.mjs', '.wasm'):
                    # ★ 静态脚本/样式/模块用 no-cache：浏览器每次都向服务器验证（304 即可），
                    #   避免改完 viewer26 后用户浏览器磁盘缓存命中导致修复不生效
                    # ★ 2026-11-04 补 .mjs/.wasm（漏项实锤）：SuperSplat 编辑器 v2.32.5→v3.7.0 升级时
                    #   index.js（.js，已 no-cache）刷新了，但 static/lib/webp/webp.wasm 命中旧缓存
                    #   （.wasm 不在名单）⇒ 新 JS 配旧 WASM，libwebp ABI 不匹配，解码恒失败，
                    #   编辑器对任何模型都报 "WebP decode failed while loading ..."。
                    #   这类"同名不带哈希 + 不在协商名单"的资源，升级必然踩坑，故一并纳入。
                    resp.headers['Cache-Control'] = 'no-cache, must-revalidate'

            def file_response(self, *args, **kwargs):
                resp = super().file_response(*args, **kwargs)
                # 从路径猜 mime
                fp = str(args[0]) if args else kwargs.get('full_path', '')
                if fp:
                    self._apply_model_headers(resp, fp)
                return resp

            async def get_response(self, path: str, scope):
                # ★ HTTP Range(206) 单区间支持（2026-09-24 渐进加载「轮廓先行」地基）：
                #   旧 starlette(<0.37) 的 StaticFiles 忽略 Range 头 → 前端 24 窗口稀疏采样
                #   会退化成 24 次全量下载（1.8GB 级文件灾难）。这里自实现单区间 206，
                #   多区间/非法区间回退父类（200 全量，语义不变）。
                try:
                    range_hdr = None
                    for _k, _v in (scope.get('headers') or []):
                        if _k == b'range':
                            range_hdr = _v.decode('latin-1', 'ignore')
                            break
                    import re as _re
                    m = _re.fullmatch(r'\s*bytes=(\d+)-(\d*)\s*', range_hdr or '')
                    if m:
                        # lookup_path 新版 starlette 为 async、旧版为 sync——两者兼容
                        _lp = self.lookup_path(path)
                        full_path, stat_result = (await _lp) if inspect.isawaitable(_lp) else _lp
                        if stat_result is not None and os.path.isfile(full_path):
                            size = stat_result.st_size
                            start = int(m.group(1))
                            end = min(int(m.group(2)) if m.group(2) else size - 1, size - 1)
                            if 0 <= start <= end < size:
                                from starlette.concurrency import run_in_threadpool

                                def _read_slice() -> bytes:
                                    with open(full_path, 'rb') as f:
                                        f.seek(start)
                                        return f.read(end - start + 1)

                                body = await run_in_threadpool(_read_slice)
                                resp = Response(body, status_code=206)
                                self._apply_model_headers(resp, full_path)
                                resp.headers['Content-Range'] = f'bytes {start}-{end}/{size}'
                                resp.headers['Content-Length'] = str(len(body))
                                return resp
                except Exception as e:  # noqa: BLE001 —— Range 分支任何异常回退父类全量响应
                    logger.warning(f"[static] Range 分支异常，回退全量: {e}")
                return await super().get_response(path, scope)

        # --- /app → web3D/backend/static/ ---
        # 前端构建产物（dist）+ viewer26 引擎等。html=True 支持 SPA 入口。
        application.mount("/app", FixedMimeStaticFiles(directory=static_dir, html=True), name="static")
        logger.info(f"Static files mounted from: {static_dir} (with fixed MIME for 3D formats)")
    else:
        # Docker 容器内路径（/app/static）
        static_dir_docker = "/app/static"
        if os.path.exists(static_dir_docker):
            application.mount("/app", StaticFiles(directory=static_dir_docker, html=True), name="static")
            logger.info(f"Static files mounted from: {static_dir_docker}")
        else:
            logger.warning(f"Static directory not found")
    
    # ===========================================================================
    # 静态文件挂载总表（★ 2026-08-09 固化，改路径前必看）
    # ---------------------------------------------------------------------------
    # __file__ = backend/app/main.py
    #   os.path.dirname(__file__)               = backend/app
    #   .parent                                 = backend
    #   .parent.parent                          = web3D (项目根)
    # 所以"上溯 3 层"的写法正确指向项目根目录。
    #
    # | URL 前缀            | 真实磁盘目录（绝对路径）                    | 用途              |
    # |---------------------|-------------------------------------------|-------------------|
    # | /app/**             | web3D/backend/static/                     | 前端构建产物+viewer|
    # | /generation-models  | web3D/backend/uploads/generation/         | AI 生成模型        |
    # | /static-models/**   | web3D/models/  ← 项目根(非backend!)       | 画廊/OpenSplat 主库|
    # | /static/previews/** | web3D/previews/                           | 降采样预览         |
    # | /supersplat-models  | web3D/models/supersplat/                  | SuperSplat 下载模型|
    #
    # ⚠️ 高频踩坑：/static-models 指向的是【项目根 models/】，
    #    不是 backend/models/！backend/models/ 下只有残留 _work_refine_*。
    #    真实 OpenSplat 产物在 web3D/models/opensplat/（82 ply + 39 log）。
    # ===========================================================================

    # --- /generation-models → web3D/backend/uploads/generation/ ---
    gen_models_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "uploads", "generation")
    gen_models_dir_abs = os.path.abspath(gen_models_dir)
    if os.path.exists(gen_models_dir_abs):
        application.mount("/generation-models", StaticFiles(directory=gen_models_dir_abs), name="generation-models")
        logger.info(f"Generation models mounted from: {gen_models_dir_abs}")
    else:
        logger.warning(f"Generation models directory not found: {gen_models_dir_abs}")


    # ========== /static-models → 项目根 web3D/models/ ==========
    # 前端画廊页面可直接访问 /static-models/opensplat/xxx.ply 等模型二进制。
    # 需同时配置 Vite proxy：/static-models -> http://localhost:8000/static-models
    # 注意：受上方 StaticModelsGuardMiddleware 白名单约束，仅 3D 模型扩展名可访问，
    #      meta.json / *.webp / 原图一律 404（见中间件注释）。
    # ★ 统一走 get_project_root()（容器侧 PROJECT_ROOT=/app，开发侧沿用 4 层=web3D/），
    #   禁止再手写 dirname 层数（容器内少一级 backend/，手写会偏移到 /models 而非 /app/models）。
    models_dir_abs = str(get_project_root() / "models")
    if os.path.exists(models_dir_abs):
        # ★ v6: 复用 FixedMimeStaticFiles 修正 GLB/PLY/SPZ 等 3D 格式的 MIME
        # ★ 2026-11-12：FixedMimeStaticFiles 仅在上方 static 目录存在时才定义；源码备份包不带
        #   backend/static 时这里会 NameError → 用 locals() 判断并回退标准 StaticFiles。
        _ModelStatic = FixedMimeStaticFiles if "FixedMimeStaticFiles" in locals() else StaticFiles
        application.mount("/static-models", _ModelStatic(directory=models_dir_abs), name="static-models")
        logger.info(f"Static models mounted from: {models_dir_abs} (with fixed MIME)")
    else:
        logger.warning(f"Models directory not found: {models_dir_abs}")

    # ========== /static/previews → 项目根 previews/ ==========
    # 降采样预览模型。统一走 get_project_root()（容器=/app/previews，开发=web3D/previews）。
    previews_dir_abs = str(get_project_root() / "previews")
    if os.path.exists(previews_dir_abs):
        application.mount("/static/previews", StaticFiles(directory=previews_dir_abs), name="previews")
        logger.info(f"Previews mounted from: {previews_dir_abs}")
    else:
        logger.warning(f"Previews directory not found: {previews_dir_abs}")

    # ========== /supersplat-models → 项目根 models/supersplat/ ==========
    # SuperSplat 下载/转换后的模型（含 meta.json + *.webp 流式分片）存放目录。
    # 统一走 get_project_root()（容器=/app/models/supersplat，开发=web3D/models/supersplat），
    # 与 supersplat_service.OUTPUT_ROOT 保持一致。
    supersplat_models_dir_abs = str(get_project_root() / "models" / "supersplat")
    if os.path.exists(supersplat_models_dir_abs):
        application.mount("/supersplat-models", StaticFiles(directory=supersplat_models_dir_abs), name="supersplat-models")
        logger.info(f"SuperSplat models mounted from: {supersplat_models_dir_abs}")
    else:
        logger.warning(f"SuperSplat models directory not found: {supersplat_models_dir_abs}")
    
    # 启动事件
    @application.on_event("startup")
    async def startup_event():
        # 单实例守护（Windows 命名互斥量）：双后端会各自拉起训练、互踩 staging。
        # 2026-12-01 实测出现过两个 uvicorn + 两个 wrapper 同时跑同一导入包。
        if os.name == "nt":
            import ctypes
            app.state._instance_mutex = ctypes.windll.kernel32.CreateMutexW(
                None, False, r"Global\Web3DBackendSingleton")
            if ctypes.windll.kernel32.GetLastError() == 183:  # ERROR_ALREADY_EXISTS
                logger.error("[Startup] 已有后端实例在运行，本实例退出（防止双实例重复训练）")
                os._exit(1)
        logger.info(f"Starting {settings.APP_NAME} v{settings.APP_VERSION}")
        logger.info(f"Environment: {settings.ENVIRONMENT}")
        # CPU 排队训练恢复：把落盘的 queued/running 项重新串起来（服务重启不丢队列）
        try:
            from app.api.v1.generation import resume_cpu_queue, cpu_queue_supervisor
            await resume_cpu_queue()
            import asyncio as _asyncio
            _asyncio.create_task(cpu_queue_supervisor())
        except Exception as _e:
            logger.warning(f"[Startup] CPU 训练队列恢复失败: {_e}")

        # ★ 进程自证：记录启动次数/时间，并判断上次是否"非正常退出"
        try:
            from app.services import runtime_meta as _rt
            _rt.mark_startup()
        except Exception as _e:  # noqa: BLE001
            logger.warning(f"[Startup] runtime_meta 失败：{_e}")

        # ★ 运行时异常兜底采集：asyncio 任务里"没人 await"的异常也要进总控台
        #   （项目里已有 unawaited_coroutine 静态检查，这里是运行时的对应面）
        _install_asyncio_error_capture()

        # ★ 2026-11-13：清理上次后端被强杀/重启时遗留的子进程（父进程已死的 splat-transform/探针浏览器）。
        #   只动「父进程已死」的自家进程；定时任务在后端进程内运行，不受影响；普通浏览器绝不碰。
        try:
            from app.services import proc_guard
            proc_guard.startup_sweep(delay=15)
        except Exception as _e:  # noqa: BLE001
            logger.warning(f"[Startup] 孤儿进程清理未启用：{_e}")

        # 注册租户查询自动过滤器
        install_tenant_filter()
        logger.info("Tenant query filter installed")

        # 0. 安全启动验证
        try:
            settings.validate_security()
            logger.info("Security validation passed")
        except ValueError as e:
            logger.error(f"Security validation failed: {e}")
            if not settings.DEBUG:
                raise

        # 1. 初始化Redis连接
        redis_manager = get_redis_manager()
        redis_connected = await redis_manager.connect()

        # 2. 初始化TaskStore（Redis可用则用Redis，否则回退到内存）
        if redis_connected and redis_manager.redis is not None:
            task_store = RedisTaskStore(redis_manager.redis)
            logger.info("[Startup] Using RedisTaskStore for task state persistence")
        else:
            task_store = MemoryTaskStore()
            logger.info("[Startup] Using MemoryTaskStore (Redis unavailable or disabled)")

        set_task_store(task_store)

        # 3. 同步数据库表结构（建缺失表 + 给已存在表补缺失列）
        #     生产模式也必须执行：create_all 不会给旧表加新列，残留数据卷 /
        #     镜像升级会导致 schema 漂移（"column does not exist"），前端接口全废。
        #     此处做幂等 schema 同步，保证 ORM 模型与库表始终一致。
        try:
            from app.database.schema_sync import sync_schema
            await sync_schema(engine)
            logger.info("Database schema synced (tables + columns)")
        except Exception as e:
            logger.error(f"Schema sync failed: {e}")

        # 3.0 迁移: 确保 model_annotations 标注表存在（幂等，零破坏；生产 DEBUG=False 也建，
        #    否则写标注端点 500、viewer-settings 读空）
        try:
            from app.models.annotation import Annotation
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all, tables=[Annotation.__table__])
            logger.info("[Startup] model_annotations table ensured")
        except Exception as e:
            logger.warning(f"model_annotations table migration skipped: {e}")

        # 3.0b 迁移: 确保空间展厅三表存在（scenes / scene_instances / scene_annotations）
        #    幂等零破坏；表未建时编排器读写端点会 500。显式列出以保证老库/生产库也补齐。
        try:
            from app.models.scene import Scene, SceneInstance, SceneAnnotation
            async with engine.begin() as conn:
                await conn.run_sync(
                    Base.metadata.create_all,
                    tables=[Scene.__table__, SceneInstance.__table__, SceneAnnotation.__table__],
                )
            logger.info("[Startup] scene tables ensured (scenes/scene_instances/scene_annotations)")
        except Exception as e:
            logger.warning(f"scene tables migration skipped: {e}")

        # 3.1 迁移: 确保 models_3d 表 format 列支持 'streaming'（SQLite CHECK约束修复）
        try:
            from app.database import async_session_maker
            async with async_session_maker() as session:
                await _ensure_streaming_format_constraint(session)
        except Exception as e:
            logger.warning(f"Streaming format migration skipped: {e}")

        # 3.2 自愈: 修复 models_3d 中 model_url 与磁盘目录不一致的 404（如漏写子目录 /static-models/xxx.sog）
        try:
            from app.utils.model_path import repair_model_urls
            fixed = await repair_model_urls()
            if fixed:
                logger.info(f"[Startup] 自愈修复 {fixed} 条模型 model_url 路径（与磁盘目录对齐）")
        except Exception as e:
            logger.warning(f"Model URL repair skipped: {e}")

        # 3.5 加载数据库中的 API 密钥覆盖配置
        try:
            from app.services.model_versions import model_versions
            await model_versions.load_db_secrets()
        except Exception as e:
            logger.warning(f"Failed to load DB API key overrides: {e}")

        # 3.6 启动时孤儿任务清理：扫描 running/queued/paused 但进程已死的任务，标记 failed
        try:
            from app.api.v1.model_convert import _cleanup_orphan_tasks, capture_main_loop
            capture_main_loop()   # ★ 记下主事件循环：心跳线程写 DB 进度时回投用
            await _cleanup_orphan_tasks()
        except Exception as e:
            logger.warning(f"Orphan task cleanup skipped: {e}")

        # 4. 自动创建默认管理员账号（如果不存在）
        try:
            from app.database import async_session_maker
            from app.models.user import User
            from app.core.security import get_password_hash
            from sqlalchemy import select
            async with async_session_maker() as session:
                result = await session.execute(select(User).where(User.username == "admin"))
                admin_user = result.scalar_one_or_none()
                if not admin_user:
                    admin_user = User(
                        id=str(uuid.uuid4()),
                        username="admin",
                        email="admin@web3d.com",
                        password_hash=get_password_hash("Admin123456"),
                        role="admin",
                        status="active",
                    )
                    session.add(admin_user)
                    await session.commit()
                    logger.info("Default admin user created: admin / Admin123456")
                else:
                    logger.debug("Admin user already exists, skipping seed")
        except Exception as e:
            logger.warning(f"Failed to seed admin user: {e}")

        # 4.1 自动灌入后台菜单种子（nav_menus 为空时）
        #    新开发者拉仓库启动即拥有完整后台侧栏，无需手动执行 migrations/seed_*.py。
        #    各脚本自带幂等检查（scope='admin' 已有数据则跳过），失败不致命。
        #    backend/database 不是 Python 包，按文件路径加载。
        try:
            import importlib.util
            from pathlib import Path as _P
            _migrations = _P(__file__).resolve().parent.parent / "database" / "migrations"
            for _seed_file in ("seed_admin_menus.py", "seed_ai_admin_menu.py", "seed_change_gate_menu.py"):
                _spec = importlib.util.spec_from_file_location(_seed_file[:-3], _migrations / _seed_file)
                _mod = importlib.util.module_from_spec(_spec)
                _spec.loader.exec_module(_mod)
                await _mod.seed()
        except Exception as e:
            logger.warning(f"Failed to seed admin menus: {e}")

        # 5. 可选：开箱即用数据自同步（AUTO_MIGRATE_SEED）
        #    部署时若挂载了开发机导出的 seed SQLite（如 /app/seed/web3d.db），
        #    且本服务目标库为 PostgreSQL，则在后台自动把开发数据同步进客户库，
        #    实现「客户解压即拥有与开发环境完全一致的数据」。失败不致命。
        seed_path = os.getenv("AUTO_MIGRATE_SEED")
        if seed_path and not settings.DATABASE_URL.startswith("sqlite"):
            if not os.path.exists(seed_path):
                logger.info(f"[AutoSeed] 跳过：seed 文件不存在 {seed_path}")
            else:
                async def _auto_migrate_seed():
                    from app.database.migrate import migrate_sqlite_to_pg
                    import sqlite3, hashlib

                    # ---- 仅首次 / 版本变化才灌库：彻底隔离，保护客户对 34 模型的编辑 ----
                    # 种子版本 = 种子库 models_3d 主键集合的哈希；模型集变化（重新打包）即自动变版。
                    # 目标库建 seed_state 标记表记录已灌版本；版本一致则跳过，绝不覆盖客户数据。
                    seed_version = None
                    force = os.getenv("FORCE_RESEED", "").lower() in ("1", "true", "yes")
                    try:
                        sc = sqlite3.connect(seed_path)
                        ids = [r[0] for r in sc.execute("SELECT id FROM models_3d ORDER BY id").fetchall()]
                        sc.close()
                        seed_version = hashlib.sha256(",".join(ids).encode("utf-8")).hexdigest()[:16]
                    except Exception as e:
                        logger.warning(f"[AutoSeed] 读取种子版本失败，将强制同步: {e}")

                    if seed_version is not None and not force:
                        try:
                            async with engine.begin() as conn:
                                await conn.execute(sa_text(
                                    "CREATE TABLE IF NOT EXISTS seed_state ("
                                    "  id INTEGER PRIMARY KEY, seed_version VARCHAR(64), seeded_at TEXT)"
                                ))
                                row = (await conn.execute(
                                    sa_text("SELECT seed_version FROM seed_state WHERE id = 1")
                                )).fetchone()
                            if row is not None and row[0] == seed_version:
                                logger.info(f"[AutoSeed] 已灌入种子版本 {seed_version}，跳过（保护客户数据）")
                                return
                        except Exception as e:
                            logger.warning(f"[AutoSeed] 读取种子标记失败，将强制同步: {e}")

                    for attempt in range(1, 6):
                        try:
                            logger.info(f"[AutoSeed] 尝试同步开发数据 ({attempt}/5): {seed_path}")
                            # ★ 排除运行时任务/日志表：避免开发机历史转换任务(convert_tasks 等)
                            #   与审计日志污染客户交付库，客户应只拿到干净的模型/配置数据。
                            summary = await migrate_sqlite_to_pg(
                                sqlite_path=seed_path,
                                pg_url=settings.DATABASE_URL,
                                mode="upsert",
                                exclude_tables=[
                                    "convert_tasks", "supersplat_tasks", "opensplat_tasks", "audit_logs",
                                ],
                            )
                            # 写入/更新种子标记，记录已灌入的版本（重启不再重复覆盖）
                            try:
                                async with engine.begin() as conn:
                                    await conn.execute(sa_text(
                                        "INSERT INTO seed_state (id, seed_version, seeded_at) "
                                        "VALUES (1, :v, :t) "
                                        "ON CONFLICT (id) DO UPDATE SET seed_version = :v, seeded_at = :t"
                                    ), {"v": seed_version, "t": datetime.now().isoformat()})
                            except Exception as e:
                                logger.warning(f"[AutoSeed] 写入种子标记失败（不影响数据）: {e}")
                            logger.info(
                                f"[AutoSeed] 完成，共同步 {summary.get('total_rows', 0)} 行，"
                                f"{len([t for t in summary.get('tables', []) if t.get('status') == 'ok'])} 张表成功"
                            )
                            return
                        except Exception as e:
                            logger.warning(f"[AutoSeed] 第 {attempt} 次失败: {e}")
                            await asyncio.sleep(5 * attempt)
                    logger.error("[AutoSeed] 多次重试后仍失败，请手动在后台「数据迁移」页同步")

                asyncio.create_task(_auto_migrate_seed())
                logger.info(f"[AutoSeed] 已安排后台同步任务: {seed_path}")
        elif seed_path:
            logger.info("[AutoSeed] 跳过：当前目标库为 SQLite，无需自动同步")

    # LLM 模型配置：幂等补列（fallback_model_id），create_all 不会给旧表加列
    @application.on_event("startup")
    async def _ensure_llm_schema():
        try:
            from app.api.v1 import llm_models as _lm
            _lm.ensure_schema()
        except Exception as e:  # noqa: BLE001
            logger.warning(f"[llm_models] 补列失败（忽略）: {e}")

    # 组件技术档案：幂等补列 + 内置种子（后台「组件」页展开行展示；只填空档案，不覆盖编辑）
    @application.on_event("startup")
    async def _ensure_component_tech_docs():
        try:
            await asyncio.to_thread(_component_tech_docs.ensure_schema)
        except Exception as e:  # noqa: BLE001
            logger.warning(f"[components] 技术档案初始化失败（忽略）: {e}")

    # 开源技术雷达：启动后补一次 + 每 6 小时自动刷新（失败只记日志，不影响启动/服务）
    _tech_radar_task = {"task": None}

    @application.on_event("startup")
    async def _boot_tech_radar():
        import asyncio as _aio

        async def _run():
            await _aio.sleep(8)   # 让其余启动项先完成，别抢 GitHub 配额
            try:
                from app.services import tech_radar as _tr
                st = _tr.stats()
                if not st.get("last_refresh_at") or st.get("stale"):
                    await _aio.to_thread(_tr.refresh, _tr.DEFAULT_MIN_STARS, False)
                    logger.info("[tech_radar] 启动后台抓取完成")
                # 每小时巡检一次「是否到点」，真正抓取受 3 天缓存约束（force=False → 未过期直接复用，
                # 不会每小时打 GitHub）；★ 不能沿用 force=True，否则 3 天节奏会被绕过又被限流。
                while True:
                    await _aio.sleep(3600)
                    try:
                        r = await _aio.to_thread(_tr.refresh, _tr.DEFAULT_MIN_STARS, False)
                        if not r.get("skipped"):
                            logger.info("[tech_radar] 定时刷新完成")
                    except Exception as e:  # noqa: BLE001
                        logger.warning(f"[tech_radar] 定时刷新失败（忽略）: {e}")
            except Exception as e:  # noqa: BLE001
                logger.warning(f"[tech_radar] 启动抓取失败（忽略）: {e}")

        _tech_radar_task["task"] = _aio.create_task(_run())

    @application.on_event("shutdown")
    async def _stop_tech_radar():
        t = _tech_radar_task.get("task")
        if t and not t.done():
            t.cancel()

    # 运维中心：定时任务调度器（线程 + 20s tick，状态落库；重启后按 next_run 续跑）
    @application.on_event("startup")
    async def _boot_ops_scheduler():
        try:
            from app.services import ops_center as _ops
            ok = _ops.start_scheduler()
            logger.info("[ops] 调度器启动：%s", ok)
        except Exception as e:  # noqa: BLE001
            logger.warning(f"[ops] 调度器启动失败（忽略）: {e}")

    @application.on_event("shutdown")
    async def _stop_ops_scheduler():
        try:
            from app.services import ops_center as _ops
            _ops.stop_scheduler()
        except Exception:  # noqa: BLE001
            pass

    # 开发库定时备份（2026-12-09 收编）：备份触发已由 ops 定时任务 db_backup 管控
    #   （后台任务管理可见可控，cron 0 9,21 * * *）；此处只保留「启动补偿」——
    #   距上次备份超 12h（凌晨未开机等）立即补一次。daemon 线程不再启动，避免双跑。
    @application.on_event("startup")
    async def _boot_db_backup():
        try:
            from datetime import datetime as _dt, timedelta as _td
            from app.services import db_backup as _bak
            last = _bak._last_backup_time()
            if last is None or _dt.now() - last > _td(hours=_bak.CATCHUP_THRESHOLD_H):
                dst = _bak.do_backup("catchup")
                logger.info("[db-backup] 启动补偿：%s", dst or "失败")
            else:
                logger.info("[db-backup] 上次备份 %s，无需补偿（触发由 ops 任务管控）", last)
        except Exception as e:  # noqa: BLE001
            logger.warning(f"[db-backup] 启动补偿失败（忽略）: {e}")

    @application.on_event("shutdown")
    async def _stop_db_backup():
        try:
            from app.services import db_backup as _bak
            _bak.stop_scheduler()
        except Exception:  # noqa: BLE001
            pass

    # 临时产物自动清理：每天一次；仅当 outputs/ 超过 warn_gb 才按保留期清理（不无事找事）
    _outputs_task = {"task": None}

    @application.on_event("startup")
    async def _boot_outputs_cleanup():
        import asyncio as _aio

        async def _loop():
            await _aio.sleep(120)   # 启动稳定后再跑，别和首屏请求抢磁盘
            while True:
                try:
                    from app.services import temp_cleanup as _tc
                    res = await _aio.to_thread(_tc.run_auto)
                    if res:
                        logger.info("[outputs] 自动清理完成：%s 个文件 / %.2fGB",
                                    res.get("deleted_files"), res.get("freed_bytes", 0) / 1024 ** 3)
                except Exception as e:  # noqa: BLE001
                    logger.warning(f"[outputs] 自动清理失败（忽略）: {e}")
                await _aio.sleep(24 * 3600)

        _outputs_task["task"] = _aio.create_task(_loop())

    @application.on_event("shutdown")
    async def _stop_outputs_cleanup():
        t = _outputs_task.get("task")
        if t and not t.done():
            t.cancel()

    # 平台健康巡检：自动调度器（手自一体；默认 enabled=False ⇒ 不自动跑，行为与今天一致）
    @application.on_event("startup")
    async def _start_health_scheduler():
        try:
            from app.services import health_store as _hs, health_scheduler as _sched
            _hs.init()
            _sched.start()
            logger.info("[health] 自动巡检调度器已启动（enabled 由后台开关控制）")
        except Exception as e:  # noqa: BLE001 —— 调度器异常不得影响服务启动
            logger.warning(f"[health] 自动巡检调度器启动失败（忽略）: {e}")

    # 关闭事件
    @application.on_event("shutdown")
    async def shutdown_event():
        logger.info("Shutting down application")
        try:
            from app.services import runtime_meta as _rt
            _rt.mark_clean_shutdown()   # 优雅关闭标记：下次启动据此判断是否"崩溃"
        except Exception:  # noqa: BLE001
            pass
        try:
            from app.services import health_scheduler as _sched
            await _sched.stop()
        except Exception:  # noqa: BLE001
            pass
        # 关闭Redis连接
        redis_manager = get_redis_manager()
        await redis_manager.disconnect()
    
    return application


app = create_application()


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(
        "app.main:app",
        host=settings.HOST,
        port=settings.PORT,
        reload=settings.DEBUG,
        workers=1 if settings.DEBUG else settings.WORKERS
    )
