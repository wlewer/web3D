# -*- coding: utf-8 -*-
"""存量 .sog 一次性回填解包（2026-09-24，镜像 auto_convert._unpack_task 行为）

对 models_3d 中 format='sog' 且无 stream_url 的记录：
  磁盘 .sog 存在且 ≥10MB → 解包到 converted/<stem>/ → 更新
  model_url/stream_url/format=streaming/model_url_fallback/metadata_json
幂等：目标 meta.json 已存在则跳过解包；原始 .sog 永不删除。
"""
import json
import os
import sqlite3
import sys
import urllib.parse
import zipfile
from datetime import datetime

ROOT = r"d:/HBuilderProjects/web3D"
DB = os.path.join(ROOT, "backend", "web3d.db")
MODELS = os.path.join(ROOT, "models")
MIN_BYTES = 10 * 1024 * 1024

con = sqlite3.connect(DB, timeout=15)
con.execute("pragma busy_timeout=15000")
cur = con.cursor()
rows = cur.execute(
    "select id, name, model_url, metadata_json from models_3d "
    "where format='sog' and (stream_url is null or stream_url='')"
).fetchall()

done, skipped, failed = [], [], []
for rid, name, model_url, meta_raw in rows:
    try:
        rel = urllib.parse.unquote((model_url or "").split("/static-models/", 1)[1].split("?")[0])
        src = os.path.join(MODELS, *rel.split("/"))
        if not os.path.isfile(src) or os.path.getsize(src) < MIN_BYTES:
            skipped.append((name, "文件缺失或过小: " + rel))
            continue
        stem = os.path.splitext(os.path.basename(src))[0]
        out_dir = os.path.join(MODELS, "converted", stem)
        meta_path = os.path.join(out_dir, "meta.json")
        if not os.path.exists(meta_path):
            os.makedirs(out_dir, exist_ok=True)
            with zipfile.ZipFile(src) as zf:
                zf.extractall(out_dir)
        if not os.path.exists(meta_path):
            skipped.append((name, "包内无 meta.json（非标准 SOG）"))
            continue
        stream_url = "/static-models/" + urllib.parse.quote(f"converted/{stem}/meta.json")
        new_model_url = "/static-models/" + urllib.parse.quote(f"converted/{stem}/meta.json")
        orig_sog_url = "/static-models/" + urllib.parse.quote(os.path.basename(src)) if "/" not in rel or rel.count("/") < 1 else "/static-models/" + urllib.parse.quote(rel)
        try:
            meta = json.loads(meta_raw) if meta_raw else {}
        except Exception:
            meta = {}
        if not isinstance(meta, dict):
            meta = {}
        meta.update({
            "auto_unpacked": True,
            "unpacked_at": datetime.utcnow().isoformat(),
            "original_sog_url": orig_sog_url,
            "backfilled": True,
        })
        cur.execute(
            "update models_3d set model_url_fallback=model_url, model_url=?, stream_url=?, "
            "format='streaming', metadata_json=? where id=?",
            (new_model_url, stream_url, json.dumps(meta, ensure_ascii=False), rid),
        )
        done.append((name, stem))
        print(f"OK   {name}: {rel} -> converted/{stem}/meta.json")
    except Exception as e:  # noqa: BLE001
        failed.append((name, str(e)))
        print(f"FAIL {name}: {e}")

con.commit()
con.close()
print(f"\nsummary: done={len(done)} skipped={len(skipped)} failed={len(failed)}")
for n, r in skipped:
    print("  skip:", n, "-", r)
sys.exit(0)
