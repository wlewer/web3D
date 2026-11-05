"""把某个模型的碰撞体标记为「已决策：不开放行走」（写 metadata.collision.walk_disabled）。

为什么需要脚本而不是手改库：
  · 该标记驱动两件事：① 巡检把 medium→low（防告警疲劳）；② 记录决策原因与日期（可追溯）。
  · 它只存在数据库里（DB 不入 git），重建库/换环境就会丢 ⇒ 用脚本保证**可复现**。
  · 复权（--undo）同样可复现：不会把"当初为什么这么定"抹掉，只把标记摘掉。

用法：
  py -3.12 scripts/ops_mark_walk_disabled.py --id <model_id> --reason "原因"        # 预演
  py -3.12 scripts/ops_mark_walk_disabled.py --id <model_id> --reason "原因" --apply
  py -3.12 scripts/ops_mark_walk_disabled.py --name 丽水莲都刘祠堂背历史文化街区 --status
  py -3.12 scripts/ops_mark_walk_disabled.py --id <model_id> --undo --apply

安全：只改 models_3d.metadata_json.collision.walk_disabled；不动产物、不动 walk_ok/walk_issues、
      不删任何文件；默认只预演，--apply 才写库，写前打印旧值。
"""
import argparse
import json
import sqlite3
import sys
from datetime import date
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DB = ROOT / "backend" / "web3d.db"


def pick(c: sqlite3.Connection, mid: str | None, name: str | None):
    if mid:
        return c.execute("select id,name,metadata_json from models_3d where id=?", (mid,)).fetchone()
    if name:
        return c.execute("select id,name,metadata_json from models_3d where name=?", (name,)).fetchone()
    return None


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--id")
    ap.add_argument("--name")
    ap.add_argument("--reason")
    ap.add_argument("--undo", action="store_true")
    ap.add_argument("--status", action="store_true")
    ap.add_argument("--apply", action="store_true")
    a = ap.parse_args()
    if not (a.id or a.name):
        print("需要 --id 或 --name"); return 2

    c = sqlite3.connect(str(DB)); c.row_factory = sqlite3.Row
    row = pick(c, a.id, a.name)
    if row is None:
        print("找不到该模型"); return 2
    md = json.loads(row["metadata_json"] or "{}")
    col = md.get("collision") if isinstance(md.get("collision"), dict) else {}
    cur = col.get("walk_disabled")

    if a.status or (not a.reason and not a.undo):
        print(f"{row['name']}（{row['id']}）")
        print("  walk_ok      =", col.get("walk_ok"))
        print("  walk_disabled=", json.dumps(cur, ensure_ascii=False) if cur else "(未设置)")
        print("  has_collision=", col.get("has_collision"))
        return 0

    if a.undo:
        if not cur:
            print("当前未设置 walk_disabled，无需撤销"); return 0
        col.pop("walk_disabled", None)
        print("将撤销 walk_disabled（旧值）:", json.dumps(cur, ensure_ascii=False))
    else:
        if not a.reason or len(a.reason.strip()) < 4:
            print("--reason 至少 4 个字符（要能说明为什么）"); return 2
        col["walk_disabled"] = {"reason": a.reason.strip(), "at": date.today().isoformat()}
        print("将写入 walk_disabled:", json.dumps(col["walk_disabled"], ensure_ascii=False))
        if col.get("walk_ok") is not False:
            print(f"⚠️ 注意：该模型 walk_ok={col.get('walk_ok')}（不是 False）。本标记只用于"
                  f"「已判定不可行走」的产物；若 walk_ok 为 True，请先复查是否标错。")

    if not a.apply:
        print("\n[预演] 未写库。确认后加 --apply")
        return 0
    md["collision"] = col
    c.execute("update models_3d set metadata_json=? where id=?",
              (json.dumps(md, ensure_ascii=False), row["id"]))
    c.commit()
    print("已写库。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
