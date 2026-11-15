import json, urllib.request
BASE = "http://localhost:8000/api/v1"
TOKEN = open("outputs/.qa_token").read().strip()
def call(method, path, body=None):
    req = urllib.request.Request(BASE+path, method=method)
    req.add_header("Content-Type", "application/json")
    req.add_header("Authorization", f"Bearer {TOKEN}")
    data = json.dumps(body).encode() if body is not None else None
    try:
        with urllib.request.urlopen(req, data, timeout=30) as r:
            return r.status, json.loads(r.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode())
for q in ["/models?page_size=5", "/models/public?page_size=5", "/models?homepage_added=true&page_size=5"]:
    s,j = call("GET", q)
    arr = j.get("data", [])
    print(f"{q} -> HTTP {s}, total={j.get('total')}, returned={len(arr)}")
    for x in arr[:3]:
        print(f"   id={x.get('id')} name={x.get('name')} status={x.get('status')} homepage_added={x.get('homepage_added')} show_on_homepage={x.get('show_on_homepage')}")
