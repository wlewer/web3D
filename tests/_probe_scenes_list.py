import json, urllib.request

def post(url, payload):
    req = urllib.request.Request(url, data=json.dumps(payload).encode(), headers={'Content-Type': 'application/json'})
    return json.load(urllib.request.urlopen(req))

login = post('http://localhost:8000/api/v1/auth/login', {'username': 'admin', 'password': 'Admin123456'})
token = login['data']['access_token']
req = urllib.request.Request('http://localhost:8000/api/v1/scenes', headers={'Authorization': f'Bearer {token}'})
for s in json.load(urllib.request.urlopen(req))['data']:
    print(s['id'], '|', s.get('name'), '|', s.get('updated_at'))
