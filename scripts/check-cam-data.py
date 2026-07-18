import requests, json

r = requests.get('http://localhost:8000/api/v1/models/public?page_size=5', timeout=5)
d = r.json()
for m in d.get('data', []):
    mid = m['id'][:8]
    name = m.get('name', '?')[:20]
    cp = m.get('camera_params', 'NONE')
    if cp != 'NONE':
        c = json.loads(cp)
        print(f'Model {mid} ({name}):')
        print(f'  position: {c.get("p")}')
        print(f'  angles: {c.get("a")}')
        print(f'  distance: {c.get("d")}')
        print(f'  fov: {c.get("f")}')
        # Check if position values look reasonable
        p = c.get('p', [0,0,0])
        dist = ((p[0]**2 + p[1]**2 + p[2]**2)**0.5)
        print(f'  dist_from_origin: {dist:.2f}')
        print()
    else:
        print(f'Model {mid}: NO camera_params')
