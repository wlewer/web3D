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
        return {'_http': e.code, '_body': e.read().decode()[:400]}

token = call('POST', f'{BASE}/auth/login', {'username': 'admin', 'password': 'Admin123456'})['data']['access_token']
r = call('GET', f'{BASE}/models/11461bc0-e8d6-4d0f-bc54-132c00591042', token=token)
print(json.dumps(r, ensure_ascii=False)[:1200])
