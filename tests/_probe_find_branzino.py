import json, urllib.request

BASE = 'http://localhost:8000/api/v1'

def call(method, url, payload=None, token=None):
    data = json.dumps(payload).encode() if payload is not None else None
    req = urllib.request.Request(url, data=data, method=method, headers={'Content-Type': 'application/json'})
    if token:
        req.add_header('Authorization', f'Bearer {token}')
    return json.load(urllib.request.urlopen(req))

token = call('POST', f'{BASE}/auth/login', {'username': 'admin', 'password': 'Admin123456'})['data']['access_token']
for page in (1, 2, 3):
    r = call('GET', f'{BASE}/models?page={page}&page_size=100', token=token)['data']
    items = r.get('items') if isinstance(r, dict) else r
    total = r.get('total') if isinstance(r, dict) else '?'
    print(f'--- page {page} total={total}')
    for m in items or []:
        print(' ', m.get('id'), '|', m.get('name'), '|', m.get('format'), '|', (m.get('file_url') or m.get('url') or '')[:80])
