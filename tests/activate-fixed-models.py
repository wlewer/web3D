"""激活修复产物：model-fixed.sog → model.sog，旧 meta.json 让位（2026-10-13）。

背景：/api/v1/models/public 端点按文件系统检测**覆盖** DB stream_url
（优先级 lod-meta.json > meta.json > model.sog，见 models.py:131-145），
故修复 bundle 必须命名为 model.sog 且旧 meta.json 改名让位才能被选中。
"""
import os
import sqlite3
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, 'backend', 'web3d.db')
MODELS = [
    ('6a83e1d6-72ca-4054-98a6-ea6d7a8c22b2', 'd7c90b1b'),
    ('9a9ffec3-55fd-4b81-a49b-f1b889220d1b', '23ebe85c'),
    ('50ce21d2-00a0-4d64-88a4-48239cd5e63b', '8d5c3046'),
    ('d69256fe-4177-4d44-bfb2-2b06892603b0', '96fe38b6'),
]

con = sqlite3.connect(DB)
for mid, h in MODELS:
    d = os.path.join(ROOT, 'models', 'supersplat', h)
    fixed = os.path.join(d, 'model-fixed.sog')
    target = os.path.join(d, 'model.sog')
    meta = os.path.join(d, 'meta.json')
    print(f'=== {h} ===')
    if not os.path.exists(fixed):
        print('  - model-fixed.sog 不存在，跳过')
        continue
    if os.path.exists(target):
        os.remove(target)
    os.rename(fixed, target)
    print(f'  ✅ model-fixed.sog → model.sog ({os.path.getsize(target)/1024/1024:.1f}MB)')
    if os.path.exists(meta):
        os.rename(meta, meta + '.orig')
        print('  ✅ 旧 meta.json → meta.json.orig（让位给 model.sog 检测）')
    cur = con.execute(
        'UPDATE models_3d SET stream_url=? WHERE id=?',
        (f'/static-models/supersplat/{h}/model.sog', mid))
    con.commit()
    print(f'  ✅ DB stream_url → model.sog (rows={cur.rowcount})')
con.close()
print('完成')
