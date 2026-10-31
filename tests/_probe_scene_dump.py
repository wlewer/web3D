import json, urllib.request

def post(url, payload):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={'Content-Type': 'application/json'})
    return json.load(urllib.request.urlopen(req))

login = post('http://localhost:8000/api/v1/auth/login', {'username': 'admin', 'password': 'Admin123456'})
token = login['data']['access_token']
req = urllib.request.Request('http://localhost:8000/api/v1/scenes/7d043381-c890-443f-90a2-9f5d83b8f4de', headers={'Authorization': f'Bearer {token}'})
d = json.load(urllib.request.urlopen(req))['data']
print('name:', d.get('name'))
print('room:', 'null' if not d.get('room') else json.dumps({k: d['room'].get(k) for k in ['overrideTransform', 'transform']}, ensure_ascii=False)[:200])
print('instances:', len(d.get('instances') or []))
print('updated_at:', d.get('updated_at'), 'version:', d.get('version'))
