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

# 取一个 approved 模型
s, j = call("GET", "/models?status=approved&page_size=5")
models = j.get("data", [])
print(f"[列表] approved 模型 {len(models)} 个")
if not models:
    print("无任何 approved 模型，无法构造场景")
    raise SystemExit(0)

m = models[0]
mid = m["id"]
print(f"[选中] id={mid} name={m.get('name')} before: homepage_added={m.get('homepage_added')} show_on_homepage={m.get('show_on_homepage')}")

# 加到首页
call("PUT", f"/models/{mid}", {"homepage_added": True, "show_on_homepage": True, "sort_order": 1})
# 确认已在列表
s3, j3 = call("GET", "/models?homepage_added=true&status=approved&page_size=100")
in_list_before = mid in [x["id"] for x in j3.get("data", [])]
print(f"[加首页后] 在列表: {in_list_before}")

# 模拟开关"关"：只 PUT show_on_homepage=false
s2, j2 = call("PUT", f"/models/{mid}", {"show_on_homepage": False})
print(f"[开关→关] HTTP {s2}")

# 复查列表（homepage_added=true 过滤）
s4, j4 = call("GET", "/models?homepage_added=true&status=approved&page_size=100")
in_list_after = mid in [x["id"] for x in j4.get("data", [])]
print(f"[关后复查列表] 共 {len(j4.get('data',[]))} 个；选中模型是否仍在列表：{in_list_after}")
print(f"  => 结论：开关'关'{'会' if not in_list_after else '不会'}把模型从列表剔除")

# 详情确认 homepage_added 是否连带被改
s5, j5 = call("GET", f"/models/{mid}")
print(f"[详情] homepage_added={j5.get('homepage_added')} show_on_homepage={j5.get('show_on_homepage')}")

# 复原：去掉 homepage_added
call("PUT", f"/models/{mid}", {"homepage_added": False, "show_on_homepage": False})
print("[复原] 已移除 homepage_added")
