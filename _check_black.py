#!/usr/bin/env python
# -*- coding: utf-8 -*-
from PIL import Image
import numpy as np
import os, json, datetime

d = json.load(open('d:/HBuilderProjects/web3D/_tmp_showcase.json', encoding='utf-8'))
items = d.get('data') or d.get('items') or []
id2name = {m['id']: (m.get('name') or m.get('display_name') or '?') for m in items}

black = []
ok = []
total = 0
os.chdir('d:/HBuilderProjects/web3D/backend/static/covers')
for f in os.listdir('.'):
    if not f.endswith('_thumb.jpg'):
        continue
    total += 1
    try:
        arr = np.array(Image.open(f).convert('RGB'))
        mt = datetime.datetime.fromtimestamp(os.path.getmtime(f)).strftime('%m-%d %H:%M')
        is_black = arr.mean() < 15 and arr.std() < 5
        kb = os.path.getsize(f) // 1024
        mid = f.replace('_thumb.jpg', '')
        full = next((m for m in id2name if m.startswith(mid)), None)
        name = id2name.get(full, '?')[:30]
        if is_black:
            black.append((f, mt, kb, name))
        else:
            ok.append((f, mt, kb, name))
    except Exception as e:
        pass

print(f'TOTAL={total} OK={len(ok)} BLACK={len(black)}')
print('=== BLACK ===')
for i, (f, mt, kb, name) in enumerate(sorted(black)):
    print(f'  {i+1:2d}. {name:30s}  {mt}  {kb}KB')
print('=== 最近OK的5个 ===')
for f, mt, kb, name in sorted(ok, key=lambda x: x[1], reverse=True)[:5]:
    print(f'  {name:30s}  {mt}  {kb}KB')
