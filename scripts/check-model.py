"""检查模型文件完整性"""
import requests, os

BASE = 'http://localhost:8000/static-models/supersplat/8c77631c'
r = requests.get(f'{BASE}/meta.json', timeout=5)
d = r.json()

print('meta.json top-level keys:', list(d.keys()))

# 检查所有流式文件
streaming_keys = ['means', 'scales', 'quats', 'sh0', 'shN']
for key in streaming_keys:
    if key not in d:
        print(f'  {key}: NOT FOUND')
        continue
    files = d[key].get('files', [])
    for f in files:
        url = f'{BASE}/{f}'
        h = requests.head(url, timeout=3)
        print(f'  {key}/{f}: HTTP {h.status_code} ({h.headers.get("content-length","?")} bytes)')

# 检查output.ply
r2 = requests.head(f'{BASE}/output.ply', timeout=3)
print(f'  output.ply: HTTP {r2.status_code}')
