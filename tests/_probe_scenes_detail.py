import json, urllib.request

def post(url, payload):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={'Content-Type': 'application/json'})
    return json.load(urllib.request.urlopen(req))

login = post('http://localhost:8000/api/v1/auth/login', {'username': 'admin', 'password': 'Admin123456'})
token = login['data']['access_token']
for sid in ['68768f84-e1f7-40a1-9764-88d5bfc7a711', 'ad221af8-2f36-4106-a33a-bc299ed518c1']:
    req = urllib.request.Request(f'http://localhost:8000/api/v1/scenes/{sid}', headers={'Authorization': f'Bearer {token}'})
    d = json.load(urllib.request.urlopen(req))['data']
    r = d.get('room') or {}
    m = r.get('model') or {}
    print(sid, '|', d.get('name'), '| room:', m.get('name'), m.get('format'), '| inst:', len(d.get('instances') or []))
    print('   url:', m.get('url'))
