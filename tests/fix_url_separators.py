# -*- coding: utf-8 -*-
"""修复 models_3d 中因 os.path.join 在 Windows 上产生的反斜杠 URL。

背景：后端用 os.path.join 拼接相对路径后直接存进 URL 字段，Windows 上分隔符为
反斜杠，导致 /static-models/supersplat\\860f2874\\meta.json 这类 URL 返回 404
（HTTP 路径只认正斜杠）。本脚本把 URL 字段中的反斜杠统一改为正斜杠。

幂等：可重复执行，无匹配时不做任何改动。

用法： .venv312\\Scripts\\python.exe tests\\fix_url_separators.py [--apply]
      默认 dry-run（只打印将要修改的行），加 --apply 才真正写入。
"""
import sqlite3
import sys
from pathlib import Path

DB_PATH = Path(__file__).resolve().parents[1] / "backend" / "web3d.db"
URL_COLUMNS = ("model_url", "thumbnail_url", "stream_url")
BACKSLASH = chr(92)


def main() -> None:
    apply_changes = "--apply" in sys.argv
    if not DB_PATH.exists():
        print(f"[ERROR] DB not found: {DB_PATH}")
        sys.exit(1)

    conn = sqlite3.connect(str(DB_PATH))
    try:
        rows = conn.execute(
            "SELECT id, name, model_url, thumbnail_url, stream_url FROM models_3d"
        ).fetchall()
    except sqlite3.OperationalError as exc:
        print(f"[WARN] {exc}")
        rows = conn.execute("SELECT id, name, model_url, thumbnail_url FROM models_3d").fetchall()
        columns = URL_COLUMNS[:2]
    else:
        columns = URL_COLUMNS

    pending = []
    for row in rows:
        record_id, name = row[0], row[1]
        for idx, column in enumerate(columns, start=2):
            value = row[idx]
            if value and BACKSLASH in value:
                pending.append((record_id, name, column, value, value.replace(BACKSLASH, "/")))

    print(f"rows scanned: {len(rows)}")
    print(f"rows needing fix: {len(pending)}")
    for record_id, name, column, old, new in pending:
        print(f"  {name} | {column}\n    old: {old}\n    new: {new}")

    if not pending:
        print("nothing to fix")
        return

    if not apply_changes:
        print("\n[dry-run] 未写入。确认无误后加 --apply 执行。")
        return

    for record_id, _name, column, _old, new in pending:
        conn.execute(f"UPDATE models_3d SET {column} = ? WHERE id = ?", (new, record_id))
    conn.commit()
    print(f"\n[OK] updated {len(pending)} field(s)")


if __name__ == "__main__":
    main()
