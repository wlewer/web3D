"""按内置功能清单自动创建录制与高斯生成闭环；确定性 ID，重复执行不覆盖人工历史。"""
from __future__ import annotations

import asyncio
import json
import sys
from pathlib import Path

from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import settings  # noqa: E402
from app.database import Base  # noqa: E402
from app.services.dev_knowledge_catalog import FEATURE_MANIFESTS  # noqa: E402
from app.services.dev_knowledge_features import sync_features  # noqa: E402

ACTOR = "feature-catalog-seed"


async def seed(database_url: str | None = None) -> dict:
    engine = create_async_engine(database_url or settings.DATABASE_URL, echo=False)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    try:
        async with engine.begin() as conn:
            await conn.run_sync(Base.metadata.create_all)
        async with sessions() as db:
            result = await sync_features(db, list(FEATURE_MANIFESTS.values()), ACTOR)
            await db.commit()
            return result
    finally:
        await engine.dispose()


if __name__ == "__main__":
    print(json.dumps(asyncio.run(seed()), ensure_ascii=False, default=str))
