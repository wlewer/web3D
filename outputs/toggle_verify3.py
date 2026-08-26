import json, urllib.request
BASE = "http://localhost:8000/api/v1"
# admin login
r = urllib.request.Request(BASE+"/auth/login", method="POST",
    data=json.dumps({"email":"admin@web3d.com","password":"Admin123456"}).encode(),
    headers={"Content-Type":"application/json"})
j = json.loads(urllib.request.urlopen(r, timeout=30).read().decode())
TOKEN = j.get("data",{}).get("access_token") or j.get("access_token")
print("admin token len:", len(TOKEN))
open("outputs/.admin_token","w").write(TOKEN)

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

# 取一个 approved 模型（public 接口已知有 112 个）
s,j = call("GET","/models/public?page_size=3")
models=j.get("data",[])
m=models[0]; mid=m["id"]
print(f"[选中] id={mid} name={m.get('name')} show_on_homepage={m.get('show_on_homepage')} homepage_added={m.get('homepage_added')}")

# 加到首页（模拟前端"添加"按钮）
call("PUT",f"/models/{mid}",{"homepage_added":True,"show_on_homepage":True,"sort_order":1})
s3,j3=call("GET","/models?homepage_added=true&status=approved&page_size=100")
in_before = mid in [x["id"] for x in j3.get("data",[])]
print(f"[加首页后] 在官网套件列表: {in_before} (总数 {len(j3.get('data',[]))})")

# 模拟开关"关"：仅传 show_on_homepage=false（与前端 handleToggleHomepageShow 完全一致）
s2,j2=call("PUT",f"/models/{mid}",{"show_on_homepage":False})
print(f"[开关→关] HTTP {s2}")

# 复查列表
s4,j4=call("GET","/models?homepage_added=true&status=approved&page_size=100")
in_after = mid in [x["id"] for x in j4.get("data",[])]
print(f"[关后复查] 在官网套件列表: {in_after} (总数 {len(j4.get('data',[]))})")
print(f"  >>> 开关'关'{'【会】' if not in_after else '【不会】'}把模型从列表剔除")

# 详情确认 homepage_added 是否被连带改
s5,j5=call("GET",f"/models/{mid}")
print(f"[详情] homepage_added={j5.get('homepage_added')} show_on_homepage={j5.get('show_on_homepage')}")

# 复原
call("PUT",f"/models/{mid}",{"homepage_added":False,"show_on_homepage":False})
print("[复原] 已移除 homepage_added=False")
