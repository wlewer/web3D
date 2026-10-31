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
d = call('GET', f'{BASE}/models/4519576a-772c-4eff-8e19-3119f29bc2d9', token=token)
for k in ['name', 'category', 'status', 'format', 'model_url', 'model_url_fallback', 'stream_url', 'file_size', 'thumbnail_url', 'metadata_json']:
    v = d.get(k)
    if k == 'metadata_json' and v:
        v = json.dumps(v, ensure_ascii=False)[:300]
    print(f'{k}: {v}')

# HTTP 探测文件本体
url = d.get('model_url') or ''
if url:
    full = url if url.startswith('http') else f'http://localhost:8000{url}'
    req = urllib.request.Request(full, headers={'Range': 'bytes=0-2047'})
    try:
        with urllib.request.urlopen(req) as resp:
            head = resp.read(2048)
            print('HTTP:', resp.status, '| len:', resp.headers.get('content-range') or resp.headers.get('content-length'), '| type:', resp.headers.get('content-type'))
            print('头部:', head[:400])
    except urllib.error.HTTPError as e:
        print('HTTP ERROR:', e.code, e.read().decode()[:200])
