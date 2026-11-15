"""
菜单 ↔ Debug 日志关联控制字段迁移（#47）
Nav Menu ↔ Debug Log association fields — Migration

需求原话：「每个官网入口创建就应该默认有个日志是否开启开关…以后都能从 debug 里面
测试某个菜单就可以打开 Debug 日志。就是做好关联控制设计。」

nav_menus 新增两列：
  - debug_scope     TEXT     绑定的 Debug 功能域（collision/lod/convert/walk/showcase…），空=不绑定
  - debug_enabled   BOOLEAN  该入口是否开启日志（默认 0）

设计约束（写在这里防后来人把它做成第二套开关）：
  日志开关的**唯一真源**仍是 `app/services/debug_log.py` 的 scope 开关表；
  菜单上的这两个字段只是同一个开关的菜单侧入口——创建/更新菜单时由
  `api/v1/website.py::_sync_menu_debug_flag()` 同步过去。未知 scope 只告警不同步，
  绝不允许"建了个菜单就把全局日志关掉"。

两列均有默认值、可空，向后兼容既有菜单。
"""
import asyncio
import sys
from pathlib import Path
from sqlalchemy.ext.asyncio import create_async_engine, async_sessionmaker
from sqlalchemy import text
import logging

logging.basicConfig(level=logging.INFO, format='%(asctime)s - %(levelname)s - %(message)s')
logger = logging.getLogger(__name__)

DATABASE_URL = "sqlite+aiosqlite:///./web3d.db"
engine = create_async_engine(DATABASE_URL, echo=False)
async_session_maker = async_sessionmaker(engine, expire_on_commit=False)

NEW_COLUMNS = [
    ("debug_scope", "TEXT"),
    ("debug_enabled", "BOOLEAN NOT NULL DEFAULT 0"),
]


async def migrate():
    async with async_session_maker() as session:
        try:
            result = await session.execute(text("PRAGMA table_info(nav_menus)"))
            existing_cols = {row[1] for row in result.fetchall()}

            for col_name, col_def in NEW_COLUMNS:
                if col_name in existing_cols:
                    logger.info(f"  ✓ {col_name} 已存在，跳过")
                    continue
                try:
                    await session.execute(text(f"ALTER TABLE nav_menus ADD COLUMN {col_name} {col_def}"))
                    logger.info(f"  + 新增 {col_name}")
                except Exception as e:
                    if "duplicate column" in str(e).lower():
                        logger.info(f"  ✓ {col_name} 已存在，跳过")
                    else:
                        raise

            await session.execute(text(
                "CREATE INDEX IF NOT EXISTS idx_nav_menus_debug_scope ON nav_menus(debug_scope)"))
            logger.info("  ✓ 创建索引 idx_nav_menus_debug_scope")

            await session.commit()
            logger.info("✅ nav_menus #47 关联控制字段迁移完成")
        except Exception as e:
            await session.rollback()
            logger.error(f"❌ 迁移失败: {e}")
            raise


async def verify():
    """迁移后自查：列真的在表上（不看 ORM 定义，看库）。"""
    async with async_session_maker() as session:
        result = await session.execute(text("PRAGMA table_info(nav_menus)"))
        cols = {row[1] for row in result.fetchall()}
        missing = [c for c, _ in NEW_COLUMNS if c not in cols]
        logger.info(f"  验证：debug_scope/debug_enabled 是否落表 => {'✅ 是' if not missing else '❌ 缺 ' + str(missing)}")
        return not missing


async def main():
    logger.info("=" * 60)
    logger.info("开始 nav_menus #47（菜单 ↔ Debug 日志关联）字段迁移...")
    logger.info("=" * 60)
    await migrate()
    ok = await verify()
    logger.info("=" * 60)
    logger.info("✅ 完成!" if ok else "⚠️ 完成但验证未通过，请检查上面的缺列提示")
    logger.info("=" * 60)
    return 0 if ok else 1


if __name__ == "__main__":
    sys.exit(asyncio.run(main()))
