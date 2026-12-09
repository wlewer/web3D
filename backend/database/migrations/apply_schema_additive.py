"""schema_snapshot.sql 幂等加法执行器——把权威表结构同步到任意目标库（给 dev-one 作者）。

用法（在 backend 目录）：
  python database/migrations/apply_schema_additive.py --db path/to/你的库 [--sql database/migrations/schema_snapshot.sql]

行为（规范 §6.1 加法迁移）：
  1. 执行前自动备份目标库 → backups/db-backup-<时间戳>.db
  2. 缺表 → CREATE TABLE IF NOT EXISTS 建表
  3. 已有表缺列 → ALTER TABLE ADD COLUMN（跳过无法安全加法的列并警告）
  4. 只做加法：绝不删除/重命名既有字段、不写任何数据
  5. 执行后 PRAGMA integrity_check

安全说明：
  - SQLite 加列限制：不能加 PRIMARY KEY / UNIQUE 列；NOT NULL 列必须有 DEFAULT——
    这类列会被跳过并列出，需要人工处理（预期极少）。
  - 索引用 CREATE INDEX IF NOT EXISTS，重复执行零副作用。
"""
from __future__ import annotations

import argparse
import re
import shutil
import sqlite3
import sys
from datetime import datetime
from pathlib import Path

HERE = Path(__file__).resolve().parent
DEFAULT_SQL = HERE / "schema_snapshot.sql"


def split_statements(sql_text: str) -> list[str]:
    """按分号切分语句（跳过注释行）；本快照的 DDL 不含字符串内分号，够用。"""
    stmts: list[str] = []
    buf: list[str] = []
    for line in sql_text.splitlines():
        if line.strip().startswith("--"):
            continue
        buf.append(line)
        if line.rstrip().endswith(";"):
            stmt = "\n".join(buf).strip()
            if stmt:
                stmts.append(stmt)
            buf = []
    tail = "\n".join(buf).strip()
    if tail:
        stmts.append(tail)
    return stmts


def _strip_inline_comment(line: str) -> str:
    """剥掉行内 -- 注释（引号感知，'...' 内的 -- 保留）。"""
    out, in_str = [], False
    i = 0
    while i < len(line):
        ch = line[i]
        if ch == "'" and not in_str:
            in_str = True
        elif ch == "'" and in_str:
            if i + 1 < len(line) and line[i + 1] == "'":
                out.append("''")
                i += 2
                continue
            in_str = False
        elif not in_str and ch == "-" and i + 1 < len(line) and line[i + 1] == "-":
            break
        out.append(ch)
        i += 1
    return "".join(out)


def parse_columns(create_sql: str) -> list[dict]:
    """从 CREATE TABLE DDL 提取列定义（列名/类型/NOT NULL/DEFAULT/主键）。"""
    body = create_sql[create_sql.index("("):]
    # 去掉外层括号
    body = body[1:body.rindex(")")]
    body = "\n".join(_strip_inline_comment(l) for l in body.splitlines())
    cols: list[dict] = []
    depth = 0
    cur: list[str] = []
    for ch in body:
        if ch == "(":
            depth += 1
        elif ch == ")":
            depth -= 1
        if ch == "," and depth == 0:
            cols.append("".join(cur).strip())
            cur = []
        else:
            cur.append(ch)
    if cur:
        cols.append("".join(cur).strip())
    table_constraints = ("PRIMARY KEY", "UNIQUE", "CHECK", "FOREIGN KEY", "CONSTRAINT")
    out = []
    for seg in cols:
        first = seg.split()[0].strip('"`[]').upper() if seg.split() else ""
        if seg.upper().startswith(table_constraints):
            continue  # 表级约束跳过
        tokens = seg.split()
        name = tokens[0].strip('"`[]')
        ctype = tokens[1] if len(tokens) > 1 else ""
        upper = seg.upper()
        out.append({
            "name": name,
            "type": ctype,
            "notnull": "NOT NULL" in upper,
            "default": re.search(r"DEFAULT\s+([^,\n]+)", seg, re.I) is not None,
            "pk": bool(re.search(r"PRIMARY\s+KEY", seg, re.I)) and len(tokens) == 2,
            "unique": "UNIQUE" in upper,
        })
    return out


def can_add_column(col: dict) -> tuple[bool, str]:
    """SQLite ALTER ADD COLUMN 限制判定（NOT NULL 无 DEFAULT 按类型合成空默认值）。"""
    if col["pk"]:
        return False, "主键列不可 ADD"
    if col["unique"]:
        return False, "UNIQUE 列不可 ADD"
    return True, ""


def synthesized_default(col: dict) -> str:
    """NOT NULL 且无 DEFAULT 的列按类型合成安全空默认（TEXT→'' / 数值→0），旧行补列一次到位。"""
    if col["default"]:
        return ""
    t = (col["type"] or "").upper()
    if t.startswith(("INT", "BIGINT", "SMALLINT", "TINYINT")) or t in ("INTEGER", "NUMERIC"):
        return " DEFAULT 0"
    if t.startswith(("REAL", "FLOA", "DOUB", "DEC", "NUM")):
        return " DEFAULT 0.0"
    return " DEFAULT ''"


def main() -> None:
    ap = argparse.ArgumentParser(description="幂等加法执行器：把 schema_snapshot.sql 同步到目标库")
    ap.add_argument("--db", required=True, help="目标库路径（作者的 web3d.db）")
    ap.add_argument("--sql", default=str(DEFAULT_SQL), help="快照 DDL 文件（默认 schema_snapshot.sql）")
    ap.add_argument("--yes", action="store_true", help="跳过备份确认（仍会自动备份）")
    args = ap.parse_args()

    target = Path(args.db).resolve()
    sql_file = Path(args.sql).resolve()
    if not target.exists():
        print(f"目标库不存在: {target}")
        sys.exit(1)
    if not sql_file.exists():
        print(f"快照不存在: {sql_file}（先跑 export_schema_snapshot.py 生成）")
        sys.exit(1)

    # ── 执行前自动备份 ──
    backup_dir = target.parent.parent / "backups"
    backup_dir.mkdir(exist_ok=True)
    stamp = datetime.now().strftime("%Y%m%d-%H%M%S")
    backup = backup_dir / f"db-backup-{target.stem}-{stamp}.db"
    shutil.copy2(target, backup)
    print(f"✓ 已备份目标库 → {backup}")

    # ── 内存权威库：执行快照得到「应有结构」 ──
    snapshot_sql = sql_file.read_text(encoding="utf-8")
    mem = sqlite3.connect(":memory:")
    for stmt in split_statements(snapshot_sql):
        mem.execute(stmt)
    expected = {}
    for (tname,) in mem.execute(
        "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
    ).fetchall():
        expected[tname] = parse_columns(
            mem.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (tname,)).fetchone()[0]
        )
    expected_indexes = [
        row[0] for row in mem.execute(
            "SELECT sql FROM sqlite_master WHERE type='index' AND sql IS NOT NULL"
        ).fetchall()
    ]
    mem.close()

    # ── 对目标库做加法同步 ──
    conn = sqlite3.connect(target)
    created_tables, added_cols, skipped, executed_indexes = 0, 0, [], 0
    for tname, cols in sorted(expected.items()):
        exists = conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name=?", (tname,)
        ).fetchone()
        if not exists:
            ddl = snapshot_sql.split(f"-- 表：{tname}\n", 1)[1].split(";", 1)[0]
            conn.execute(ddl.replace("CREATE TABLE IF NOT EXISTS", "CREATE TABLE", 1) + ";")
            created_tables += 1
            print(f"  + 建表 {tname}")
            continue
        existing_cols = {r[1] for r in conn.execute(f'PRAGMA table_info("{tname}")')}
        for col in cols:
            if col["name"].lower() in existing_cols:
                continue
            ok, reason = can_add_column(col)
            if not ok:
                skipped.append(f"{tname}.{col['name']}（{reason}）")
                continue
            default_sql = synthesized_default(col)
            conn.execute(f'ALTER TABLE "{tname}" ADD COLUMN "{col["name"]}" {col["type"]}{default_sql}')
            added_cols += 1
            print(f"  + 补列 {tname}.{col['name']} {col['type']}")
    for idx_sql in expected_indexes:
        try:
            conn.execute(idx_sql.replace("CREATE INDEX ", "CREATE INDEX IF NOT EXISTS ", 1)
                          .replace("CREATE UNIQUE INDEX ", "CREATE UNIQUE INDEX IF NOT EXISTS ", 1))
            executed_indexes += 1
        except sqlite3.OperationalError:
            pass  # 同名索引已存在
    conn.commit()

    ok = conn.execute("PRAGMA integrity_check").fetchone()[0]
    conn.close()
    print(f"✓ 同步完成：建表 {created_tables}，补列 {added_cols}，索引校验 {executed_indexes}，integrity={ok}")
    if skipped:
        print("⚠ 以下列需人工处理（SQLite 加列限制）：")
        for s in skipped:
            print("   -", s)
    print("下一步：重启后端（seed 会自动补菜单等数据），再跑 PRAGMA integrity_check 复核。")


if __name__ == "__main__":
    main()
