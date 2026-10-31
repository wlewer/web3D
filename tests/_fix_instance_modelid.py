import json, urllib.request

BASE = 'http://localhost:8000/api/v1'
SCENE_ID = '7d043381-c890-443f-90a2-9f5d83b8f4de'

def call(method, url, payload=None, token=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={'Content-Type': 'application/json'})
    if token:
        req.add_header('Authorization', f'Bearer {token}')
    return json.load(urllib.request.urlopen(req))

token = call('POST', f'{BASE}/auth/login', {'username': 'admin', 'password': 'Admin123456'})['data']['access_token']
cur = call('GET', f'{BASE}/scenes/{SCENE_ID}', token=token)['data']
body = {
    'name': cur.get('name'),
    'status': cur.get('status'),
    'version': cur.get('version'),
    'room': cur.get('room'),
    'instances': cur.get('instances'),
    'cruise': cur.get('cruise'),
    'panels': cur.get('panels') or [],
    'coverUrl': cur.get('coverUrl'),
}
for it in body['instances'] or []:
    if it.get('instanceId') == 'inst-muo9rbb9-32j':
        it['model']['modelId'] = '3bf335d1-897e-46c4-863a-826adc5c7b53'   # Branzino Amarin (spz)
        it['model']['name'] = 'Branzino Amarin'
res = call('PUT', f'{BASE}/scenes/{SCENE_ID}', body, token=token)
back = call('GET', f'{BASE}/scenes/{SCENE_ID}', token=token)['data']
inst = (back.get('instances') or [{}])[0]
print('room:', 'OK' if back.get('room') else 'NULL',
      '| instance modelId:', (inst.get('model') or {}).get('modelId'),
      '| alias:', inst.get('alias'),
      '| override:', json.dumps((back.get('room') or {}).get('overrideTransform')))
