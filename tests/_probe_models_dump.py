import json, urllib.request

BASE = 'http://localhost:8000/api/v1'

def call(method, url, payload=None, token=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={'Content-Type': 'application/json'})
    if token:
        req.add_header('Authorization', f'Bearer {token}')
    try:
        return json.load(urllib.request.urlopen(req))
    except urllib.error.HTTPError as e:
        return {'_http': e.code, '_body': e.read().decode()[:300]}

token = call('POST', f'{BASE}/auth/login', {'username': 'admin', 'password': 'Admin123456'})['data']['access_token']
r = call('GET', f'{BASE}/models?page=1&page_size=200', token=token)
data = r.get('data')
items = data.get('items') if isinstance(data, dict) else data
print('total:', (data.get('total') if isinstance(data, dict) else '?'), '| count:', len(items or []))
for m in items or []:
    name = m.get('name') or ''
    if '国庆' in name or 'new' in name.lower() or 'New' in name:
        print({k: m.get(k) for k in ['id', 'name', 'category', 'status', 'format', 'file_url', 'file_size', 'thumbnail_url', 'created_at']})
