"""
数据库迁移：为 models_3d 表新增手机端同步字段
Database migration: Add show_in_mobile field to models_3d table

用途：admin 模型列表新增「手机端」Switch 开关，控制模型是否同步到手机端 App 画廊。
      手机端 App 通过 GET /api/v1/models/public?show_in_mobile=true 拉取已标记的模型。
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent.parent.parent))

from app.database import engine
from sqlalchemy import inspect, text
from loguru import logger


async def add_show_in_mobile():
    """为 models_3d 表新增 show_in_mobile 字段"""
    try:
        async with engine.begin() as conn:
            def table_exists(sync_conn):
                return inspect(sync_conn).has_table("models_3d")
            exists = await conn.run_sync(table_exists)
            if not exists:
                logger.warning("models_3d 表不存在，跳过迁移")
                return False

            def get_columns(sync_conn):
                return [col["name"] for col in inspect(sync_conn).get_columns("models_3d")]
            existing_columns = await conn.run_sync(get_columns)

            if "show_in_mobile" not in existing_columns:
                await conn.execute(text(
                    "ALTER TABLE models_3d ADD COLUMN show_in_mobile BOOLEAN DEFAULT 0"
                ))
                logger.success("✅ 新增字段: show_in_mobile (BOOLEAN, 默认 false)")

            # 幂等回填：把历史行中可能的 NULL 置为 FALSE，避免 Pydantic 校验 None 报错
            try:
                result = await conn.execute(text(
                    "UPDATE models_3d SET show_in_mobile = 0 WHERE show_in_mobile IS NULL"
                ))
                updated = getattr(result, "rowcount", None)
                logger.success(f"✅ 回填 show_in_mobile=0 完成（影响行数: {updated}）")
            except Exception as e:
                logger.warning(f"⚠️ 回填 show_in_mobile 失败（可忽略，列已存在即可）: {e}")

            # ===== 新增 mobile_visible（L2 手机端 App 显示开关，默认 TRUE） =====
            if "mobile_visible" not in existing_columns:
                await conn.execute(text(
                    "ALTER TABLE models_3d ADD COLUMN mobile_visible BOOLEAN DEFAULT 1"
                ))
                logger.success("✅ 新增字段: mobile_visible (BOOLEAN, 默认 true)")

            try:
                result = await conn.execute(text(
                    "UPDATE models_3d SET mobile_visible = 1 WHERE mobile_visible IS NULL"
                ))
                updated = getattr(result, "rowcount", None)
                logger.success(f"✅ 回填 mobile_visible=1 完成（影响行数: {updated}）")
            except Exception as e:
                logger.warning(f"⚠️ 回填 mobile_visible 失败（可忽略，列已存在即可）: {e}")

            return True

    except Exception as e:
        logger.error(f"❌ 迁移失败: {e}")
        import traceback
        traceback.print_exc()
        return False


if __name__ == "__main__":
    import asyncio
    success = asyncio.run(add_show_in_mobile())
    sys.exit(0 if success else 1)
