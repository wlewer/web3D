"""
检查预览图匹配情况
"""
import requests, os

r = requests.get('http://localhost:8000/api/v1/models/public?page_size=200', timeout=5)
d = r.json()
models = d.get('data', [])
print(f'Total models: {len(models)}')

previews_dir = 'D:/HBuilderProjects/web3D/previews/'
existing = set(f.lower().replace('.webp', '') for f in os.listdir(previews_dir) if f.endswith('.webp'))
print(f'Existing webp files: {len(existing)}')

found = 0
missing = []
for m in models:
    tid = m['id'][:8] if m.get('id') else ''
    if tid.lower() in existing:
        found += 1
    else:
        missing.append((tid, m.get('name', '?')[:20]))

print(f'Matching: {found}/{len(models)}')
print(f'Missing count: {len(missing)}')
print('First 10 missing:', missing[:10])
