"""
Web3D Backend - 应用入口
FastAPI application entry point
"""
from fastapi import FastAPI, Request
from fastapi.responses import RedirectResponse
from fastapi.middleware.cors import CORSMiddleware
from fastapi.staticfiles import StaticFiles
from loguru import logger
import os
import uuid

from dotenv import load_dotenv
load_dotenv()  # 加载 backend/.env，确保 OPENSPLAT_REAL 等变量生效

from app.config import settings
from app.database import engine, Base
from app.api.v1 import auth, users, models, templates, generation, experimental, quota, website, tenants, model_pipeline, pages, supersplat, model_convert
from app.api.v1 import render_engines as render_engines_router
from app.api.v1 import official_repos as official_repos_router
from sqlalchemy import text as sa_text
from app.api.v1 import settings as settings_router
from app.api.v1 import system as system_router
from app.api.v1 import preview as preview_router
from app.core.redis_client import get_redis_manager
from app.core.task_store import RedisTaskStore, MemoryTaskStore, set_task_store
from app.core.rate_limiter import setup_rate_limiting
from app.core.tenant_middleware import TenantResolverMiddleware
from app.core.tenant_filter import install_tenant_filter
from starlette.middleware.base import BaseHTTPMiddleware
from starlette.responses import Response


# 允许在 /static-models 下直接访问的 3D 模型扩展名白名单
# 目的：models/ 整目录被挂载到 /static-models，若不限制，_work_<uid>/nerf_project/images/*.jpg
# 等原始上传图会通过 URL 直接泄露（隐私/安全风险）。这里只放行模型文件，拒绝图片/JSON/目录。
_STATIC_MODELS_ALLOWED_EXTS = {
    '.ply', '.splat', '.spz', '.glb', '.gltf', '.obj', '.fbx', '.stl', '.drc', '.bin',
}


class StaticModelsGuardMiddleware(BaseHTTPMiddleware):
    """/static-models 扩展名白名单：仅放行 3D 模型文件，拦截图片/meta.json/_work_ 目录等。"""

    async def dispatch(self, request, call_next):
        path = request.url.path
        if path.startswith('/static-models'):
            ext = os.path.splitext(path)[1].lower()
            if ext not in _STATIC_MODELS_ALLOWED_EXTS:
                # 非模型文件（含 _work_* 原始图片、meta.json、目录浏览）→ 拒绝
                return Response(status_code=404)
        return await call_next(request)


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
    
    # 先注册API路由（确保优先级高于静态文件）
    application.include_router(auth.router, prefix="/api/v1/auth", tags=["认证"])
    application.include_router(users.router, prefix="/api/v1/users", tags=["用户"])
    application.include_router(models.router, prefix="/api/v1/models", tags=["3D模型"])
    application.include_router(templates.router, prefix="/api/v1/templates", tags=["模板"])
    application.include_router(generation.router, prefix="/api/v1", tags=["3D生成"])
    application.include_router(experimental.router, prefix="/api/v1", tags=["实验性功能"])
    application.include_router(quota.router, prefix="/api/v1", tags=["额度管理"])
    application.include_router(settings_router.router, prefix="/api/v1/settings", tags=["系统设置"])
    
    # SuperSplat 模型下载路由
    application.include_router(supersplat.router, prefix="/api/v1/settings", tags=["SuperSplat下载"])
    
    # 模型格式转换路由
    application.include_router(model_convert.router, prefix="/api/v1/settings", tags=["模型转换"])
    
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

    # 渲染引擎插件化与版本控制（无认证，前端统一解析层消费）
    application.include_router(render_engines_router.router, prefix="/api/v1", tags=["渲染引擎"])

    # PlayCanvas 官方套件同步清单（引擎中心「官方套件」备份说明）
    application.include_router(official_repos_router.router, prefix="/api/v1", tags=["官方套件"])

    # 媒体处理路由（视频抽帧工具）
    from app.api.v1 import media as media_router
    application.include_router(media_router.router, prefix="/api/v1", tags=["媒体处理"])
    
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
            "admin_frontend": "http://localhost:5173/admin/login",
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
    
    # 配置CORS
    application.add_middleware(
        CORSMiddleware,
        allow_origins=settings.CORS_ORIGINS,
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )
    
    # 配置租户解析中间件（在CORS之后、限流之前）
    application.add_middleware(TenantResolverMiddleware)

    # ★ 商业级安全：/static-models 扩展名白名单（防 _work_* 原图泄露）
    application.add_middleware(StaticModelsGuardMiddleware)
    
    # 配置限流中间件
    setup_rate_limiting(application)
    
    # 最后挂载静态文件到子路径（避免拦截API）
    static_dir = os.path.join(os.path.dirname(__file__), "..", "static")
    if os.path.exists(static_dir):
        # ★ v6: 自定义 StaticFiles 修正 3D 格式的 MIME（GLB/GLTF/SPZ/PLY/SPLAT）
        from fastapi.staticfiles import StaticFiles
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
            """修正 3D 模型文件的 MIME + 静态资源缓存优化"""
            def file_response(self, *args, **kwargs):
                resp = super().file_response(*args, **kwargs)
                # 从路径猜 mime
                fp = str(args[0]) if args else kwargs.get('full_path', '')
                if fp:
                    mt, _ = mimetypes.guess_type(fp)
                    if mt:
                        resp.headers['content-type'] = mt
                    # ★ 3D 模型文件 + 纹理长期缓存（不可变内容，版本通过 URL 更新管理）
                    ext = os.path.splitext(fp)[1].lower()
                    if ext in ('.splat', '.ply', '.spz', '.ksplat', '.sog', '.glb', '.gltf', '.webp'):
                        resp.headers['Cache-Control'] = 'public, max-age=86400, immutable'
                    elif ext in ('.json',):
                        resp.headers['Cache-Control'] = 'public, max-age=300'
                    elif ext in ('.html', '.js', '.css'):
                        # ★ 静态脚本/样式用 no-cache：浏览器每次都向服务器验证（304 即可），
                        #   避免改完 viewer26 后用户浏览器磁盘缓存命中导致修复不生效
                        resp.headers['Cache-Control'] = 'no-cache, must-revalidate'
                return resp

        application.mount("/app", FixedMimeStaticFiles(directory=static_dir, html=True), name="static")
        logger.info(f"Static files mounted from: {static_dir} (with fixed MIME for 3D formats)")
    else:
        # Docker 容器内路径
        static_dir_docker = "/app/static"
        if os.path.exists(static_dir_docker):
            application.mount("/app", StaticFiles(directory=static_dir_docker, html=True), name="static")
            logger.info(f"Static files mounted from: {static_dir_docker}")
        else:
            logger.warning(f"Static directory not found")
    
    # 挂载生成模型的静态文件目录（用于浏览器直接访问自动保存的生成模型）
    gen_models_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "uploads", "generation")
    gen_models_dir_abs = os.path.abspath(gen_models_dir)
    if os.path.exists(gen_models_dir_abs):
        application.mount("/generation-models", StaticFiles(directory=gen_models_dir_abs), name="generation-models")
        logger.info(f"Generation models mounted from: {gen_models_dir_abs}")
    else:
        logger.warning(f"Generation models directory not found: {gen_models_dir_abs}")


    # ========== 挂载根目录 models/ 静态文件 ==========
    # 前端画廊页面可以直接访问 /static-models/ 获取模型文件
    # 需同时配置 Vite proxy 代理 /static-models -> http://localhost:8000/static-models
    # 注意：__file__ 是 backend/app/main.py，需要上溯 3 层到项目根目录 web3D/
    models_dir = os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
        "models"
    )
    models_dir_abs = os.path.abspath(models_dir)
    if os.path.exists(models_dir_abs):
        # ★ v6: 复用 FixedMimeStaticFiles 修正 GLB/PLY/SPZ 等 3D 格式的 MIME
        application.mount("/static-models", FixedMimeStaticFiles(directory=models_dir_abs), name="static-models")
        logger.info(f"Static models mounted from: {models_dir_abs} (with fixed MIME)")
    else:
        logger.warning(f"Models directory not found: {models_dir_abs}")

    # ========== 挂载降采样预览模型（注意不要用 /app/previews，会被 /app 静态文件挂载拦截）==========
    previews_dir = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), "..", "previews")
    previews_dir_abs = os.path.abspath(previews_dir)
    if os.path.exists(previews_dir_abs):
        application.mount("/static/previews", StaticFiles(directory=previews_dir_abs), name="previews")
        logger.info(f"Previews mounted from: {previews_dir_abs}")
    else:
        logger.warning(f"Previews directory not found: {previews_dir_abs}")

    # ========== 挂载 SuperSplat 下载模型静态文件 ==========
    # SuperSplat 模型存储在 D:\HBuilderProjects\web3D\models\supersplat\
    # ★ 修复(2026-08-03)：与 /static-models 一致，需上溯 3 层到项目根 web3D/
    supersplat_models_dir = os.path.join(
        os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))),
        "models", "supersplat"
    )
    supersplat_models_dir_abs = os.path.abspath(supersplat_models_dir)
    if os.path.exists(supersplat_models_dir_abs):
        application.mount("/supersplat-models", StaticFiles(directory=supersplat_models_dir_abs), name="supersplat-models")
        logger.info(f"SuperSplat models mounted from: {supersplat_models_dir_abs}")
    else:
        logger.warning(f"SuperSplat models directory not found: {supersplat_models_dir_abs}")
    
    # 启动事件
    @application.on_event("startup")
    async def startup_event():
        logger.info(f"Starting {settings.APP_NAME} v{settings.APP_VERSION}")
        logger.info(f"Environment: {settings.ENVIRONMENT}")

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

        # 3. 创建数据库表（生产环境应使用Alembic迁移）
        if settings.DEBUG:
            async with engine.begin() as conn:
                await conn.run_sync(Base.metadata.create_all)
            logger.info("Database tables created (DEBUG mode)")

        # 3.1 迁移: 确保 models_3d 表 format 列支持 'streaming'（SQLite CHECK约束修复）
        try:
            from app.database import async_session_maker
            async with async_session_maker() as session:
                await _ensure_streaming_format_constraint(session)
        except Exception as e:
            logger.warning(f"Streaming format migration skipped: {e}")

        # 3.5 加载数据库中的 API 密钥覆盖配置
        try:
            from app.services.model_versions import model_versions
            await model_versions.load_db_secrets()
        except Exception as e:
            logger.warning(f"Failed to load DB API key overrides: {e}")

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
    
    # 关闭事件
    @application.on_event("shutdown")
    async def shutdown_event():
        logger.info("Shutting down application")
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
