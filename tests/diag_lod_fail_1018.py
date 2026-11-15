# -*- coding: utf-8 -*-
"""
diag_lod_fail_1018.py —— LOD 转换失败诊断（单次运行，规则 210）
对象：扬州博物馆国宝厅 / 上海贵州路109号"好八连"展馆三层（admin 列表「转换失败」）
输出：
  ① models_3d 两行（stream_url/model_url/stream_format/metadata 原始URL）
  ② convert_tasks 相关记录（状态/报错原文/输出路径）
  ③ 磁盘取证：源文件、lod-meta.json、转换目录内容
"""
import sqlite3, os, json, sys

BASE = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(BASE, 'backend', 'web3d.db')
SM = os.path.join(BASE, 'backend', 'static-models')
NAMES = ['扬州博物馆国宝厅', '好八连']

con = sqlite3.connect(DB)
con.row_factory = sqlite3.Row
cur = con.cursor()

def cols(t):
    return [r[1] for r in cur.execute(f'PRAGMA table_info({t})').fetchall()]

print('== ① models_3d ==')
mcols = cols('models_3d')
ids = []
for n in NAMES:
    for row in cur.execute("SELECT * FROM models_3d WHERE name LIKE ?", (f'%{n}%',)).fetchall():
        ids.append(row['id'])
        print(f"-- {row['name']} (id={row['id']})")
        for k in ('stream_format', 'stream_url', 'model_url', 'format', 'file_size', 'approved', 'metadata_json'):
            if k in mcols:
                v = row[k]
                if k == 'metadata_json' and v:
                    try:
                        v = json.dumps(json.loads(v), ensure_ascii=False)[:600]
                    except Exception:
                        v = str(v)[:600]
                print(f"   {k}: {v}")

print('\n== ② convert_tasks ==')
tcols = cols('convert_tasks')
print('columns:', tcols)
q, args = '', []
if 'model_id' in tcols and ids:
    q = 'SELECT * FROM convert_tasks WHERE model_id IN (%s) ORDER BY rowid DESC LIMIT 12' % ','.join('?' * len(ids))
    args = ids
if not q:
    q = 'SELECT * FROM convert_tasks ORDER BY rowid DESC LIMIT 12'
for row in cur.execute(q, args).fetchall():
    d = dict(row)
    print(f"-- task={d.get('task_id') or d.get('id')} model_id={d.get('model_id')}")
    for k in ('file_name', 'target_format', 'status', 'progress', 'error', 'message', 'output_path', 'created_at', 'updated_at'):
        if k in d and d[k] not in (None, ''):
            v = str(d[k])
            print(f"   {k}: {v[:400]}")

print('\n== ③ 磁盘取证 ==')
# 模型文件路径探测
paths = []
for n in NAMES:
    for row in cur.execute("SELECT stream_url, model_url FROM models_3d WHERE name LIKE ?", (f'%{n}%',)).fetchall():
        for u in (row['stream_url'], row['model_url']):
            if u:
                rel = u.split('/static-models/')[-1].split('?')[0]
                try:
                    from urllib.parse import unquote
                    rel = unquote(rel)
                except Exception:
                    pass
                paths.append(os.path.join(SM, rel))
for p in paths:
    d = os.path.dirname(p)
    print(f"-- {p}  exists={os.path.exists(p)}")
    if os.path.isdir(d):
        entries = sorted(os.listdir(d))
        print(f"   目录({len(entries)}): {entries[:20]}")
        print(f"   lod-meta.json: {os.path.exists(os.path.join(d, 'lod-meta.json'))}")
# ztx/10-19 目录概览
ztx = os.path.join(SM, 'ztx')
if os.path.isdir(ztx):
    for sub in sorted(os.listdir(ztx)):
        sd = os.path.join(ztx, sub)
        if os.path.isdir(sd):
            fl = sorted(os.listdir(sd))
            print(f"[ztx/{sub}] {len(fl)} 项: {fl[:12]}")
            for f in fl:
                fp = os.path.join(sd, f)
                if os.path.isfile(fp):
                    print(f"    {f}: {os.path.getsize(fp)/(1024*1024):.1f}MB")
con.close()
print('\nDONE')
