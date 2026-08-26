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

# 1) 取 homepage_added=true 的模型
s, j = call("GET", "/models?homepage_added=true&status=approved&page_size=5")
models = j.get("data", [])
print(f"[列表] 返回 {len(models)} 个 homepage_added=true 模型")
if not models:
    print("无可用模型，跳过")
    raise SystemExit(0)

m = models[0]
mid = m["id"]
print(f"[选中] id={mid} name={m.get('name')} homepage_added={m.get('homepage_added')} show_on_homepage={m.get('show_on_homepage')}")

# 2) 只 PUT show_on_homepage=false（模拟前端开关"关"）
s2, j2 = call("PUT", f"/models/{mid}", {"show_on_homepage": False})
print(f"[PUT 关] HTTP {s2}")

# 3) 再查列表（homepage_added=true 过滤），看是否还在
s3, j3 = call("GET", "/models?homepage_added=true&status=approved&page_size=100")
ids_after = [x["id"] for x in j3.get("data", [])]
print(f"[复查列表] 共 {len(ids_after)} 个；选中模型是否仍在列表：{mid in ids_after}")

# 4) 再取该模型详情，确认 homepage_added 有没有被连带改
s4, j4 = call("GET", f"/models/{mid}")
print(f"[详情] homepage_added={j4.get('homepage_added')} show_on_homepage={j4.get('show_on_homepage')}")

# 5) 复原：把 show_on_homepage 设回原值
orig = m.get("show_on_homepage", True)
call("PUT", f"/models/{mid}", {"show_on_homepage": orig})
print(f"[复原] 已把 show_on_homepage 设回 {orig}")
