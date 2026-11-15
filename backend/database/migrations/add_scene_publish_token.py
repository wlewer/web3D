"""
Database migration: scenes 表新增 publish_token（数据源处理设计 v1.0 §5.1）
- scenes table: add publish_token column (nullable；NULL=不校验，灰度兼容)
- 发布时生成/轮换（scene_service.publish_scene），发布者随展厅链接分发
"""
import sqlite3
import os
import sys

DB_PATH = os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))), 'web3d.db')


def migrate():
    print("Database:", DB_PATH)

    if not os.path.exists(DB_PATH):
        print("Database file not found:", DB_PATH)
        return False

    conn = sqlite3.connect(DB_PATH)
    cursor = conn.cursor()

    try:
        cursor.execute("PRAGMA table_info(scenes)")
        columns = {row[1] for row in cursor.fetchall()}
        print("scenes columns:", sorted(columns))

        if 'publish_token' not in columns:
            cursor.execute("ALTER TABLE scenes ADD COLUMN publish_token VARCHAR(64)")
            print("Added publish_token column")
        else:
            print("publish_token column already exists")

        conn.commit()
        print("Migration completed successfully!")
        return True
    except Exception as e:
        conn.rollback()
        print(f"Migration failed: {e}")
        return False
    finally:
        conn.close()


if __name__ == '__main__':
    success = migrate()
    sys.exit(0 if success else 1)
