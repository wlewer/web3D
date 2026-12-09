"""从权威开发库导出完整表结构快照 → schema_snapshot.sql（单次生成，结果入库）。

真源：backend/web3d.db（唯一开发库）。产物：
  - 全部表的 CREATE TABLE IF NOT EXISTS（原始列定义/外键/约束原样保留）
  - 全部显式索引的 CREATE INDEX IF NOT EXISTS
用途：交给 dev-one 作者对本地库做「加法同步」——配合 apply_schema_additive.py 执行。
重新生成：python backend/database/migrations/export_schema_snapshot.py
"""
from __future__ import annotations

import sqlite3
import sys
from datetime import datetime
from pathlib import Path

DB = Path(__file__).resolve().parent.parent.parent / "web3d.db"
OUT = Path(__file__).resolve().parent / "schema_snapshot.sql"


def main() -> None:
    if not DB.exists():
        print(f"权威库不存在: {DB}")
        sys.exit(1)
    conn = sqlite3.connect(DB)
    conn.row_factory = sqlite3.Row

    tables = conn.execute(
        "SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' "
        "ORDER BY name"
    ).fetchall()
    indexes = conn.execute(
        "SELECT name, sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL ORDER BY name"
    ).fetchall()

    lines: list[str] = []
    lines.append("-- =============================================================")
    lines.append("-- web3D 完整表结构快照（给 dev-one 作者的建表/对表脚本）")
    lines.append(f"-- 生成时间：{datetime.now().strftime('%Y-%m-%d %H:%M')} (GMT+8)")
    lines.append(f"-- 真源：backend/web3d.db ｜ 表 {len(tables)} 张 ｜ 显式索引 {len(indexes)} 个")
    lines.append("-- 执行方式：python backend/database/migrations/apply_schema_additive.py --db <你的库>")
    lines.append("--         （执行器自动：缺表建表 / 缺列 ADD COLUMN / 执行前备份 / integrity_check）")
    lines.append("-- ⚠ 幂等加法：只建缺失的表、只补缺失的列；绝不删除/重命名既有字段（规范 §6.1）。")
    lines.append("-- =============================================================")
    lines.append("")
    lines.append("-- ===== 表（85 张，按名字母序）=====")
    for t in tables:
        ddl = t["sql"].replace("CREATE TABLE ", "CREATE TABLE IF NOT EXISTS ", 1)
        lines.append("")
        lines.append(f"-- 表：{t['name']}")
        lines.append(ddl.rstrip() + ";")
    lines.append("")
    lines.append("-- ===== 显式索引（173 个，按名字母序）=====")
    for i in indexes:
        ddl = i["sql"].replace("CREATE INDEX ", "CREATE INDEX IF NOT EXISTS ", 1)
        ddl = ddl.replace("CREATE UNIQUE INDEX ", "CREATE UNIQUE INDEX IF NOT EXISTS ", 1)
        lines.append(ddl.rstrip() + ";")
    lines.append("")

    OUT.write_text("\n".join(lines), encoding="utf-8", newline="\n")
    conn.close()
    print(f"已生成 {OUT}（表 {len(tables)} / 索引 {len(indexes)}，{OUT.stat().st_size // 1024} KB）")


if __name__ == "__main__":
    main()
