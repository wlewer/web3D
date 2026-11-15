import json, urllib.request

def post(url, payload):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={'Content-Type': 'application/json'})
    return json.load(urllib.request.urlopen(req))

login = post('http://localhost:8000/api/v1/auth/login', {'username': 'admin', 'password': 'Admin123456'})
token = login['data']['access_token']
req = urllib.request.Request('http://localhost:8000/api/v1/scenes/7d043381-c890-443f-90a2-9f5d83b8f4de', headers={'Authorization': f'Bearer {token}'})
d = json.load(urllib.request.urlopen(req))['data']
print('room.defaultCamera:', json.dumps(d['room'].get('defaultCamera'), ensure_ascii=False))
for it in d.get('instances') or []:
    m = it.get('model') or {}
    print('instance:', it.get('instanceId'), it.get('alias'))
    print('  model:', m.get('name'), m.get('format'), m.get('url'))
    print('  transform:', it.get('transform'))
    print('  motion:', json.dumps(it.get('motion'), ensure_ascii=False))
    print('  hotspot:', json.dumps(it.get('hotspot'), ensure_ascii=False))
    print('  fit:', json.dumps(it.get('fit'), ensure_ascii=False))
