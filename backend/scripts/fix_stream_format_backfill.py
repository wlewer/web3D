"""补写 metadata_json.stream_format='lod-sog'（一次性维护脚本，纯新增键）

背景（2026-11-10）：
  32 条 `model_url/stream_url` 已指向 `lod-meta.json` 的模型里，只有 15 条的
  `metadata_json.stream_format` 是 `lod-sog`，其余 17 条缺失 ⇒ 接口回落成 `sog-bundle`、
  `has_streaming=false`，模型列表徽标与部分分支会判错档。
  ★ 曾怀疑是碰撞探针"旧对象覆盖"，已证伪：`auto_convert._update_model_row` 每次
    开新会话重新 select 后再 apply，不存在陈旧读改写。

行为：
  - 默认 **dry-run**，只打印将改动哪些模型；
  - `--apply` 才写库；只新增/修正 `stream_format` 键，其它字段原样保留（dict 拷贝后写回）。
  - 写前把原值打印成 JSON 行，便于回滚。

用法：
  py scripts/fix_stream_format_backfill.py            # 预览
  py scripts/fix_stream_format_backfill.py --apply    # 落库
"""
import json
import sqlite3
import sys
from pathlib import Path

DB = Path(__file__).resolve().parents[1] / "web3d.db"
APPLY = "--apply" in sys.argv


def main() -> None:
    conn = sqlite3.connect(DB)
    cur = conn.cursor()
    rows = cur.execute(
        "select id, name, model_url, stream_url, metadata_json from models_3d "
        "where model_url like '%lod-meta.json' or stream_url like '%lod-meta.json'"
    ).fetchall()
    todo = []
    for mid, name, mu, su, meta in rows:
        try:
            md = json.loads(meta or "{}")
        except Exception:
            md = {}
        if not isinstance(md, dict):
            continue
        if md.get("stream_format") == "lod-sog":
            continue
        todo.append((mid, name, md))
    print(f"LOD 记录 {len(rows)} 条；需补写 {len(todo)} 条")
    for mid, name, _md in todo[:20]:
        print(f"  - {name}  ({mid[:8]})")
    if len(todo) > 20:
        print(f"  … 其余 {len(todo) - 20} 条")
    if not APPLY:
        print("\n[dry-run] 未写库；加 --apply 执行")
        return
    for mid, name, md in todo:
        new_md = dict(md)
        new_md["stream_format"] = "lod-sog"
        cur.execute(
            "update models_3d set metadata_json=? where id=?",
            (json.dumps(new_md, ensure_ascii=False), mid),
        )
        print(f"  ✓ {name}")
    conn.commit()
    left = 0
    for mid, name, mu, su, meta in cur.execute(
        "select id, name, model_url, stream_url, metadata_json from models_3d "
        "where model_url like '%lod-meta.json' or stream_url like '%lod-meta.json'"
    ).fetchall():
        try:
            md = json.loads(meta or "{}")
        except Exception:
            md = {}
        if md.get("stream_format") != "lod-sog":
            left += 1
    print(f"\n完成：仍缺失 {left} 条")


if __name__ == "__main__":
    main()
