"""只读审计 + 受控修复：把「SOG v3 却按流式(meta.json)入库」的模型改回 PLY。

背景（2026-11-21）：新版 SuperSplat 导出 SOG meta version=3，当前预览引擎的 SogParser 不支持，
表现为后台预览/上传向导第 2 步黑屏。若同目录已有 output.ply，应改用 PLY 入库。

纪律：
  · 默认 **dry-run**（只看不改），加 --apply 才写库；
  · 写库前把旧值落盘到 backups/sog_v3_streaming_repair_<ts>.json（可回退）；
  · 只改 model_url / stream_url / format / file_size / metadata.sog_version，不动文件、不删源。

用法：
  py scripts/ops_repair_sog_v3_streaming.py            # 预览
  py scripts/ops_repair_sog_v3_streaming.py --apply    # 执行
"""
from __future__ import annotations

import json
import sqlite3
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DB = ROOT / "backend" / "web3d.db"
BACKUPS = ROOT / "backups"


def main() -> int:
    apply = "--apply" in sys.argv
    conn = sqlite3.connect(str(DB))
    conn.row_factory = sqlite3.Row
    rows = [dict(r) for r in conn.execute(
        "select id,name,model_url,stream_url,format,file_size,metadata_json from models_3d")]
    targets = []
    for r in rows:
        urls = [u for u in (r.get("model_url"), r.get("stream_url")) if u]
        meta_urls = [u for u in urls if u.endswith("/meta.json")]
        if not meta_urls:
            continue
        meta_rel = meta_urls[0].replace("/static-models/", "").split("?")[0]
        meta_abs = ROOT / "models" / meta_rel
        try:
            ver = int((json.loads(meta_abs.read_text(encoding="utf-8")[:400000]) or {}).get("version") or 0)
        except Exception:
            continue
        if ver < 3:
            continue
        ply_abs = meta_abs.parent / "output.ply"
        targets.append({
            "id": r["id"], "name": r["name"], "version": ver,
            "meta": meta_abs, "ply": ply_abs, "ply_ok": ply_abs.is_file(),
            "old": {k: r.get(k) for k in ("model_url", "stream_url", "format", "file_size", "metadata_json")},
        })

    print(f"命中 v3 流式记录：{len(targets)}")
    for t in targets:
        print(f"  {'OK ' if t['ply_ok'] else 'SKIP'} {t['name'][:26]:28} v{t['version']} "
              f"ply={t['ply'].stat().st_size/1048576:.1f}MB" if t["ply_ok"] else
              f"  SKIP {t['name'][:26]:28} v{t['version']} 无 output.ply（需先转换）")
    if not apply:
        print("\n（dry-run，未写库；确认后加 --apply）")
        return 0

    actionable = [t for t in targets if t["ply_ok"]]
    if not actionable:
        print("无可修复项")
        return 0
    BACKUPS.mkdir(exist_ok=True)
    stamp = time.strftime("%Y%m%d-%H%M%S")
    bak = BACKUPS / f"sog_v3_streaming_repair_{stamp}.json"
    bak.write_text(json.dumps([{k: t[k] for k in ("id", "name", "version", "old")} for t in actionable],
                              ensure_ascii=False, indent=2), encoding="utf-8")
    for t in actionable:
        rel = t["ply"].resolve().relative_to(ROOT / "models").as_posix()
        ply_url = f"/static-models/{rel}"
        md = {}
        try:
            md = json.loads(t["old"]["metadata_json"]) if isinstance(t["old"]["metadata_json"], str) else (t["old"]["metadata_json"] or {})
        except Exception:
            md = {}
        md["sog_version"] = t["version"]
        conn.execute(
            "update models_3d set model_url=?, stream_url=NULL, format='ply', file_size=?, metadata_json=? where id=?",
            (ply_url, t["ply"].stat().st_size, json.dumps(md, ensure_ascii=False), t["id"]),
        )
    conn.commit()
    print(f"已修复 {len(actionable)} 条；旧值备份：{bak.relative_to(ROOT)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
