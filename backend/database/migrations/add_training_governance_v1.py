"""
训练治理数据表迁移 v1（幂等）
================================
新增/补齐：
  1. dev_model_runs：capture/import 血缘、哈希、门禁、晋级、基线、发布模型
  2. orbit_capture_sessions：录制→训练不可变护照表
  3. opensplat_tasks：capture_session_id / import_uid / input_kind

执行：
  cd backend
  python -m database.migrations.add_training_governance_v1

说明：
  - SQLite 与 PostgreSQL 均可执行；已存在列/表/索引自动跳过。
  - 代码启动时的 schema sync 仍保留；本迁移用于已有库显式升级和交付审计。
"""
from __future__ import annotations

import asyncio
import logging
import sys
from pathlib import Path

from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

_BACKEND_DIR = Path(__file__).resolve().parent.parent.parent
if str(_BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(_BACKEND_DIR))

from app.config import settings  # noqa: E402

logging.basicConfig(level=logging.INFO, format="%(asctime)s - %(levelname)s - %(message)s")
logger = logging.getLogger(__name__)

DEV_MODEL_COLUMNS = [
    ("capture_session_id", "VARCHAR(36)"),
    ("import_uid", "VARCHAR(40)"),
    ("parent_run_uid", "VARCHAR(120)"),
    ("config_hash", "VARCHAR(64) NOT NULL DEFAULT ''"),
    ("artifact_sha256", "VARCHAR(64) NOT NULL DEFAULT ''"),
    ("model_sha256", "VARCHAR(64) NOT NULL DEFAULT ''"),
    ("gate_status", "VARCHAR(20) NOT NULL DEFAULT 'not_evaluated'"),
    ("gate_json", "JSON"),
    ("promotion_stage", "VARCHAR(20) NOT NULL DEFAULT 'experimental'"),
    ("is_baseline", "BOOLEAN DEFAULT FALSE"),
    ("promoted_by", "VARCHAR(100) NOT NULL DEFAULT ''"),
    ("promoted_at", "TIMESTAMP"),
    ("model_id", "VARCHAR(36)"),
]

TASK_COLUMNS = [
    ("capture_session_id", "VARCHAR(36)"),
    ("import_uid", "VARCHAR(40)"),
    ("input_kind", "VARCHAR(24)"),
]

ORBIT_SESSIONS_DDL = """
CREATE TABLE IF NOT EXISTS orbit_capture_sessions (
    id VARCHAR(36) PRIMARY KEY,
    capture_token VARCHAR(80),
    import_uid VARCHAR(40) NOT NULL,
    profile_id VARCHAR(36),
    created_by VARCHAR(36) NOT NULL,
    family_key VARCHAR(120) NOT NULL DEFAULT '',
    model_key VARCHAR(512) NOT NULL DEFAULT '',
    work_ref VARCHAR(160) NOT NULL DEFAULT '',
    scene_ref VARCHAR(160) NOT NULL DEFAULT '',
    status VARCHAR(24) NOT NULL DEFAULT 'imported',
    grade VARCHAR(8) NOT NULL DEFAULT 'unknown',
    grade_reason JSON,
    frame_count INTEGER NOT NULL DEFAULT 0,
    manifest_json JSON,
    artifact_uri TEXT NOT NULL DEFAULT '',
    artifact_sha256 VARCHAR(64) NOT NULL DEFAULT '',
    manifest_sha256 VARCHAR(64) NOT NULL DEFAULT '',
    created_at TIMESTAMP,
    finished_at TIMESTAMP,
    updated_at TIMESTAMP
)
"""


async def _columns(conn, table: str) -> set[str]:
    if settings.DATABASE_URL.startswith("sqlite"):
        rows = await conn.execute(text(f"PRAGMA table_info({table})"))
        return {row[1] for row in rows.fetchall()}
    rows = await conn.execute(
        text("SELECT column_name FROM information_schema.columns WHERE table_name = :table"),
        {"table": table},
    )
    return {row[0] for row in rows.fetchall()}


async def _table_exists(conn, table: str) -> bool:
    if settings.DATABASE_URL.startswith("sqlite"):
        row = (await conn.execute(
            text("SELECT name FROM sqlite_master WHERE type='table' AND name=:name"),
            {"name": table},
        )).first()
    else:
        row = (await conn.execute(
            text("SELECT 1 FROM information_schema.tables WHERE table_name=:name"),
            {"name": table},
        )).first()
    return row is not None


async def _add_columns(conn, table: str, columns: list[tuple[str, str]]) -> None:
    if not await _table_exists(conn, table):
        logger.warning("  - 表 %s 不存在，跳过列迁移", table)
        return
    existing = await _columns(conn, table)
    for name, ddl in columns:
        if name in existing:
            logger.info("  = %s.%s 已存在", table, name)
            continue
        # PostgreSQL 的 JSON 列没有默认值；SQLite 也允许 NULL，代码侧有默认。
        await conn.execute(text(f'ALTER TABLE {table} ADD COLUMN "{name}" {ddl}'))
        logger.info("  + %s.%s", table, name)


async def _indexes(conn) -> None:
    for sql in (
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_orbit_capture_session_token ON orbit_capture_sessions(capture_token)",
        "CREATE UNIQUE INDEX IF NOT EXISTS ix_orbit_capture_session_import ON orbit_capture_sessions(import_uid)",
        "CREATE INDEX IF NOT EXISTS ix_orbit_capture_session_owner ON orbit_capture_sessions(created_by, created_at)",
        "CREATE INDEX IF NOT EXISTS ix_orbit_capture_session_profile ON orbit_capture_sessions(profile_id, created_at)",
        "CREATE INDEX IF NOT EXISTS ix_dev_model_runs_capture ON dev_model_runs(capture_session_id)",
        "CREATE INDEX IF NOT EXISTS ix_dev_model_runs_import ON dev_model_runs(import_uid)",
        "CREATE INDEX IF NOT EXISTS ix_dev_model_runs_gate ON dev_model_runs(gate_status)",
        "CREATE INDEX IF NOT EXISTS ix_dev_model_runs_stage ON dev_model_runs(promotion_stage)",
        "CREATE INDEX IF NOT EXISTS ix_dev_model_runs_model ON dev_model_runs(model_id)",
        "CREATE INDEX IF NOT EXISTS ix_opensplat_tasks_capture ON opensplat_tasks(capture_session_id)",
        "CREATE INDEX IF NOT EXISTS ix_opensplat_tasks_import ON opensplat_tasks(import_uid)",
    ):
        try:
            await conn.execute(text(sql))
        except Exception as exc:  # index/table differences must not abort the whole upgrade
            logger.warning("  ! 索引跳过: %s", exc)


async def run() -> None:
    engine = create_async_engine(settings.DATABASE_URL, echo=False)
    try:
        async with engine.begin() as conn:
            logger.info("1) dev_model_runs 治理字段")
            await _add_columns(conn, "dev_model_runs", DEV_MODEL_COLUMNS)
            logger.info("2) orbit_capture_sessions 护照表")
            await conn.execute(text(ORBIT_SESSIONS_DDL))
            logger.info("3) opensplat_tasks 血缘字段")
            await _add_columns(conn, "opensplat_tasks", TASK_COLUMNS)
            logger.info("4) 索引")
            await _indexes(conn)
        logger.info("✅ training governance v1 迁移完成")
    finally:
        await engine.dispose()


if __name__ == "__main__":
    asyncio.run(run())
