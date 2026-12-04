#!/usr/bin/env python
"""
等 LOD 建造完成 → 验证产物 → 触发并等待碰撞体 → 验证产物（只读+显式提交）。
用法：python scripts/ops/finalize-lod-collision.py <model_id> [lod_task_id] [碰撞等待分钟=60]
"""
import json
import sys
import time
import urllib.request
from pathlib import Path

B = 'http://localhost:8000/api/v1'
ROOT = Path(__file__).resolve().parents[2]
model_id = sys.argv[1]
lod_task = sys.argv[2] if len(sys.argv) > 2 else ''
col_wait_min = int(sys.argv[3]) if len(sys.argv) > 3 else 60


def _req(method, path, body=None, tok=None):
    data = json.dumps(body).encode() if body is not None else None
    r = urllib.request.Request(B + path, data=data, method=method)
    r.add_header('Content-Type', 'application/json')
    if tok:
        r.add_header('Authorization', 'Bearer ' + tok)
    return json.loads(urllib.request.urlopen(r, timeout=60).read().decode())


tok = _req('POST', '/auth/login', {'username': 'admin', 'password': 'Admin123456'})['data']['access_token']

# 1) 等 LOD 任务
if lod_task:
    t0 = time.time()
    while time.time() - t0 < 180 * 60:
        d = _req('GET', '/settings/model-convert/status/' + lod_task, tok=tok)
        st = d.get('status')
        print(f"[lod {int(time.time()-t0)}s] {st} {d.get('progress')}% {(d.get('message') or '')[:100]}", flush=True)
        if st == 'completed':
            break
        if st in ('failed', 'cancelled'):
            print('❌ LOD 任务失败:', d.get('message'))
            sys.exit(1)
        time.sleep(30)
    else:
        print('❌ LOD 等待超时')
        sys.exit(2)

# 2) 验证 LOD 产物
model = next((m for m in _req('GET', '/models?page_size=300', tok=tok)['data'] if m['id'] == model_id), None)
if not model:
    print('❌ 模型不存在')
    sys.exit(1)
print('模型:', model.get('name'), '| stream_url=', model.get('stream_url'), '| stream_format=', model.get('stream_format'))
su = model.get('stream_url') or ''
meta = None
if su.startswith('/static-models/'):
    meta = ROOT / 'models' / su[len('/static-models/'):]
if not meta or not meta.is_file():
    # 兜底：converted/<模型名>/lod-meta.json
    cand = ROOT / 'models' / 'converted' / str(model.get('name')) / 'lod-meta.json'
    meta = cand if cand.is_file() else None
if not meta:
    print('❌ 未找到 lod-meta.json（stream_url=', su, '）')
    sys.exit(1)
doc = json.loads(meta.read_text(encoding='utf-8'))
nodes = doc.get('nodes') or doc.get('chunks') or []
files = doc.get('files') or []
size = sum(f.stat().st_size for f in meta.parent.rglob('*') if f.is_file())
print(f"✅ LOD 产物: {meta} | 节点/块 {len(nodes)} | 文件 {len(files)} | 目录 {size/1024/1024:.1f}MB")

# 3) 触发碰撞（幂等）
res = _req('POST', '/settings/model-convert/build-collision', {'model_ids': [model_id]}, tok)
print('碰撞提交:', json.dumps(res, ensure_ascii=False))
if res.get('skipped'):
    print('（跳过原因见上；若已就绪则无需重建）')

# 4) 等碰撞
t0 = time.time()
last = ''
while time.time() - t0 < col_wait_min * 60:
    try:
        st = _req('GET', '/settings/model-convert/build-collision/status', tok=tok)
        rows = st.get('data') if isinstance(st, dict) else st
        rows = rows if isinstance(rows, list) else []
        mine = [r for r in rows if model_id in json.dumps(r, ensure_ascii=False)]
        line = json.dumps(mine[0] if mine else rows[0] if rows else {}, ensure_ascii=False)[:300]
        if line != last:
            print(f"[col {int(time.time()-t0)}s] {line}", flush=True)
            last = line
        s = (mine[0] if mine else {}).get('status')
        if s in ('completed', 'failed', 'done', 'success'):
            break
    except Exception as e:
        print(f"[col {int(time.time()-t0)}s] poll-error {e}", flush=True)
    time.sleep(15)

# 5) 验证碰撞产物
name = str(model.get('name'))
dirs = [ROOT / 'models' / 'converted' / name, ROOT / 'models' / 'ztx' / '10-29', ROOT / 'models']
hits = []
for d in dirs:
    if not d.is_dir():
        continue
    for sub in (d, d / 'collision'):
        for fn in ('scene.voxel.json', 'scene.voxel.bin', 'collision.json'):
            p = sub / fn
            if p.is_file():
                hits.append((p, p.stat().st_size))
if hits:
    for p, s in hits:
        print(f'✅ 碰撞产物 {p} ({s/1024/1024:.2f}MB)')
    sys.exit(0)
print('❌ 未找到碰撞产物（检查碰撞批次日志 / build-collision/log/{task_id}）')
sys.exit(1)
