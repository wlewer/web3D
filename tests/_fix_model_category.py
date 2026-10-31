"""把 2026国庆（11461bc0）的分类从 art 改为 scene。
理由：它是 173 万点天安门广场大场景，实际被用作空间底模；
底模候选判定（format.isSpaceBaseModel 单一真源）要求 category ∈ scene/architecture/nature
或文件 ≥100MB——该模型 24.37MB（流式转换后体积），分类错标 art 导致「选择空间底模」搜不到。
"""
import json, urllib.request

BASE = 'http://localhost:8000/api/v1'

def call(method, url, payload=None, token=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={'Content-Type': 'application/json'})
    if token:
        req.add_header('Authorization', f'Bearer {token}')
    return json.load(urllib.request.urlopen(req))

token = call('POST', f'{BASE}/auth/login', {'username': 'admin', 'password': 'Admin123456'})['data']['access_token']
body = call('GET', f'{BASE}/models/11461bc0-e8d6-4d0f-bc54-132c00591042', token=token)
print('当前分类:', body.get('category'))
res = call('PUT', f'{BASE}/models/11461bc0-e8d6-4d0f-bc54-132c00591042',
           {'name': body.get('name'), 'category': 'scene'}, token=token)
print('更新后分类:', (res or {}).get('category'), '| http:', res.get('_http') if isinstance(res, dict) else 'ok')
