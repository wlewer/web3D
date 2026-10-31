"""恢复被清空的场景 7d043381（77周年国庆）：
room=2026国庆(streaming) + overrideTransform(π 翻转) + 商品实例 海鲈鱼(spz)。
数据来源：2026-09-30 对该场景的 API 快照（本仓库 tests/_probe_scene_7d04.py 输出）。
不可恢复项（快照时即为此值）：defaultCamera=null、panels=[]、coverUrl=null、
实例 hotspot=null、notes=[]、info=默认模板。
"""
import json, urllib.request

BASE = 'http://localhost:8000/api/v1'
SCENE_ID = '7d043381-c890-443f-90a2-9f5d83b8f4de'

def call(method, url, payload=None, token=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={'Content-Type': 'application/json'})
    if token:
        req.add_header('Authorization', f'Bearer {token}')
    return json.load(urllib.request.urlopen(req))

login = call('POST', f'{BASE}/auth/login', {'username': 'admin', 'password': 'Admin123456'})
token = login['data']['access_token']

# 1) 从模型库取两个模型的权威 modelId（快照里 room modelId 已知，实例 modelId 需查库）
models = call('GET', f'{BASE}/models?page=1&page_size=200', token=token)
items = models['data']['items'] if isinstance(models['data'], dict) and 'items' in models['data'] else models['data']

def find(kw):
    for m in items:
        if kw in (m.get('name') or '') or kw in (m.get('file_name') or ''):
            return m
    return None

room_m = find('2026国庆') or {}
inst_m = find('海鲈鱼') or {}
print('room model:', room_m.get('id'), room_m.get('name'), room_m.get('format'))
print('instance model:', inst_m.get('id'), inst_m.get('name'), inst_m.get('format'))

# 2) 组装恢复文档
import math
doc = {
    'name': '77周年国庆',
    'status': 'draft',
    'room': {
        'model': {
            'modelId': room_m.get('id') or '11461bc0-e8d6-4d0f-bc54-132c00591042',
            'name': room_m.get('name') or '2026国庆',
            'format': 'streaming',
            'url': room_m.get('stream_url') or 'http://localhost:8000/static-models/converted/2026国庆/meta.json',
            'streaming': True,
            'thumbnail': room_m.get('thumbnail_url'),
        },
        'transform': {'position': [0, 0, 0], 'rotation': [0, 0, 0], 'scale': 1},
        'defaultCamera': None,
        'description': '',
        'overrideTransform': {'rotation': [math.pi, 0, 0], 'position': [0, 0, 0], 'scale': 1},
    },
    'instances': [{
        'instanceId': 'inst-muo9rbb9-32j',
        'model': {
            'modelId': inst_m.get('id'),
            'name': inst_m.get('name') or '海鲈鱼',
            'format': 'spz',
            'url': inst_m.get('file_url') or 'http://localhost:8000/static-models/食物/branzino-amarin.spz',
            'streaming': False,
            'thumbnail': inst_m.get('thumbnail_url'),
        },
        'alias': '海鲈鱼',
        'transform': {'position': [9.5314, -6.5989, 19.1463], 'rotation': [0, 0, 0], 'scale': 1},
        'fit': {'pivotDone': True},
        'hotspot': None,
        'notes': [],
        'info': {'category': '未分类', 'tagline': '', 'specs': [], 'price': None, 'dimension': None, 'summary': ''},
        'posterImage': None,
        'shotCamera': None,
    }],
    'cruise': {'enabled': False, 'intervalMs': 4000, 'loop': True, 'mode': 'orbit', 'waypoints': [], 'speed': 1.5},
    'panels': [],
    'coverUrl': None,
}

# 3) 查当前 version（乐观锁），再 PUT
cur = call('GET', f'{BASE}/scenes/{SCENE_ID}', token=token)['data']
ver = cur.get('version')
print('当前 version:', ver, '| room 为空:', cur.get('room') is None)
res = call('PUT', f'{BASE}/scenes/{SCENE_ID}', {**doc, 'version': ver}, token=token)
print('保存结果:', res.get('code'), res.get('message'))

# 4) 回读校验
back = call('GET', f'{BASE}/scenes/{SCENE_ID}', token=token)['data']
print('恢复后 room:', 'OK' if back.get('room') else 'NULL', '| instances:', len(back.get('instances') or []))
