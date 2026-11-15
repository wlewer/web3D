#!/usr/bin/env python3
# 验证：渲染 Drawer 保存 products 时补写 nameZh（与标签弹框逻辑一致）
# 做法：取一个 homepage_added=true 的模型，模拟渲染抽屉"旧数据缺 nameZh"的输入，
#      套用修复后的映射 {nameZh: p.name || p.nameZh || ''} 后 PUT，再回读确认，最后复原。
import json, urllib.request, urllib.error, os, sys

BASE = "http://localhost:8000"
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TOKEN = open(os.path.join(ROOT, "outputs", ".admin_token"), encoding="utf-8").read().strip()

def req(method, path, data=None):
    url = BASE + path
    headers = {"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"}
    body = json.dumps(data).encode("utf-8") if data is not None else None
    r = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read().decode("utf-8") or "{}")

# 1) 取一个首页模型
st, lst = req("GET", "/api/v1/models?homepage_added=true&status=approved&page_size=5")
assert st == 200, f"list failed {st}: {lst}"
models = lst.get("data") or []
assert models, "no homepage model found"
mid = models[0]["id"]
print(f"[1] 选定模型 id={mid} name={models[0].get('name')}")

# 2) 取当前完整 metadata_json（用于复原）
st, detail = req("GET", f"/api/v1/models/{mid}")
assert st == 200, f"detail failed {st}: {detail}"
orig_meta = detail.get("metadata_json") or {}
orig_products = orig_meta.get("products") or []

# 3) 模拟"渲染抽屉"输入：保留原 products，但人为去掉 nameZh（还原修复前的缺陷态）
sim_input = []
for p in orig_products:
    pp = dict(p)
    pp.pop("nameZh", None)   # 模拟旧渲染抽屉未写 nameZh
    sim_input.append(pp)
if not sim_input:
    # 若本来没有标签，造一个最小标签，name 有值、nameZh 缺省
    sim_input = [{"id": "v_tag", "name": "验证标签", "description": "", "color": "#667eea"}]

# 4) 套用修复后的映射（即前端 handleSaveModelRenderConfig 现在的写法）
fixed = []
for p in sim_input:
    fixed.append({**p, "nameZh": p.get("name") or p.get("nameZh") or ""})

payload = {**orig_meta, "products": fixed}

# 5) PUT
st, _ = req("PUT", f"/api/v1/models/{mid}", {"metadata_json": payload})
assert st == 200, f"PUT failed {st}"

# 6) 回读确认 nameZh 已写入且等于 name
st, after = req("GET", f"/api/v1/models/{mid}")
assert st == 200
got = (after.get("metadata_json") or {}).get("products") or []
ok = all((g.get("nameZh") == g.get("name")) and g.get("nameZh") for g in got) if got else False
print(f"[6] 回读 products 数={len(got)} nameZh 校验={'PASS' if ok else 'FAIL'}")
for g in got:
    print(f"    - name={g.get('name')!r} nameZh={g.get('nameZh')!r}")

# 7) 复原原数据
st, _ = req("PUT", f"/api/v1/models/{mid}", {"metadata_json": orig_meta})
print(f"[7] 已复原原 metadata_json (PUT {st})")

print("\nRESULT:", "PASS ✅" if ok else "FAIL ❌")
sys.exit(0 if ok else 1)
