"""为 dev_items 增加 feature_key 列与唯一索引；兼容 SQLite/PostgreSQL，可重复执行。"""
from __future__ import annotations

import asyncio
import sys
from pathlib import Path

from sqlalchemy import inspect, text
from sqlalchemy.ext.asyncio import create_async_engine

BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.config import settings  # noqa: E402

INDEX_NAME = "ix_dev_items_feature_key"


async def migrate(database_url: str | None = None) -> dict:
    engine = create_async_engine(database_url or settings.DATABASE_URL, echo=False)
    result = {"column_added": False, "index_created": False}
    try:
        async with engine.begin() as conn:
            names = await conn.run_sync(lambda sync: inspect(sync).get_table_names())
            if "dev_items" not in names:
                raise RuntimeError("dev_items 不存在，请先启动服务完成 schema_sync")
            columns = await conn.run_sync(lambda sync: inspect(sync).get_columns("dev_items"))
            if "feature_key" not in {column["name"] for column in columns}:
                await conn.execute(text("ALTER TABLE dev_items ADD COLUMN feature_key VARCHAR(80)"))
                result["column_added"] = True
            indexes = await conn.run_sync(lambda sync: inspect(sync).get_indexes("dev_items"))
            if INDEX_NAME not in {index["name"] for index in indexes}:
                await conn.execute(text(
                    f"CREATE UNIQUE INDEX {INDEX_NAME} ON dev_items (feature_key)"
                ))
                result["index_created"] = True
    finally:
        await engine.dispose()
    return result


if __name__ == "__main__":
    print(asyncio.run(migrate()))
