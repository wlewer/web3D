"""
Web3D Backend - 数据库连接
Database connection and session management
"""
from sqlalchemy import event
from sqlalchemy.ext.asyncio import create_async_engine, AsyncSession, async_sessionmaker
from sqlalchemy.orm import DeclarativeBase
from app.config import settings


# ★ SQLite 并发治理（2026-10-12）：
#   下载任务高频写进度 + 前端 2s 轮询任务列表 ⇒ 默认 delete 模式下写锁阻塞读，
#   读请求撞锁抛 "database is locked" ⇒ 管理页反复弹「加载任务列表失败」。
#   WAL 模式读写互不阻塞；busy_timeout 让偶发竞争自旋等待而非直接报错。
def _sqlite_pragmas(dbapi_conn, _rec):
    cur = dbapi_conn.cursor()
    cur.execute("PRAGMA journal_mode=WAL")
    cur.execute("PRAGMA busy_timeout=15000")   # ms
    cur.execute("PRAGMA synchronous=NORMAL")
    cur.close()


# 创建异步引擎
if settings.DATABASE_URL.startswith("sqlite"):
    # SQLite不需要连接池参数
    engine = create_async_engine(
        settings.DATABASE_URL,
        echo=settings.SQL_ECHO,
        connect_args={"timeout": 30},  # aiosqlite 层 busy timeout（秒）
    )
    event.listen(engine.sync_engine, "connect", _sqlite_pragmas)
else:
    # PostgreSQL需要连接池
    engine = create_async_engine(
        settings.DATABASE_URL,
        pool_size=settings.DATABASE_POOL_SIZE,
        max_overflow=settings.DATABASE_MAX_OVERFLOW,
        echo=settings.SQL_ECHO,
    )

# 创建会话工厂
async_session_maker = async_sessionmaker(
    engine,
    class_=AsyncSession,
    expire_on_commit=False,
    autocommit=False,
    autoflush=False,
)


class Base(DeclarativeBase):
    """SQLAlchemy基类"""
    pass


async def get_db() -> AsyncSession:
    """
    获取数据库会话依赖
    Dependency to get database session
    """
    async with async_session_maker() as session:
        try:
            yield session
            await session.commit()
        except Exception:
            await session.rollback()
            raise
        finally:
            await session.close()
