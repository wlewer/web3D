"""
迁移：convert_tasks 增加 model_id 列（2026-10-18）

背景：LOD 三条建造路径（上传自动 auto-lod / 模型行内单模型 / 转换页批量）此前只有
batch-lod 路径写 ConvertTask，且无 model_id 关联 ⇒ 模型列表无法聚合「转换中/失败」
状态，上传自动 LOD 全程无 UI 可见性（只写 status.json 磁盘文件）。

本迁移：
1. convert_tasks 增加 model_id VARCHAR(36) 可空列 + 索引（幂等，已存在则跳过）。

用法：python backend/database/migrations/add_convert_task_model_id.py
"""

import sqlite3
import sys
from pathlib import Path

DB_PATH = Path(__file__).resolve().parents[2] / "web3d.db"


def migrate():
    if not DB_PATH.exists():
        print(f"[migrate] 数据库不存在: {DB_PATH}（跳过，首次建库时 create_all 会含新列）")
        return
    conn = sqlite3.connect(str(DB_PATH))
    cur = conn.cursor()
    try:
        cols = {r[1] for r in cur.execute("PRAGMA table_info(convert_tasks)").fetchall()}
        if "model_id" in cols:
            print("[migrate] convert_tasks.model_id 已存在，跳过")
        else:
            cur.execute("ALTER TABLE convert_tasks ADD COLUMN model_id VARCHAR(36)")
            print("[migrate] convert_tasks.model_id 列已添加")
        idx_names = {r[1] for r in cur.execute("PRAGMA index_list(convert_tasks)").fetchall()}
        if not any("model_id" in n for n in idx_names):
            cur.execute("CREATE INDEX IF NOT EXISTS ix_convert_tasks_model_id ON convert_tasks(model_id)")
            print("[migrate] ix_convert_tasks_model_id 索引已创建")
        conn.commit()
        print("[migrate] done")
    finally:
        conn.close()


if __name__ == "__main__":
    migrate()
    sys.exit(0)
