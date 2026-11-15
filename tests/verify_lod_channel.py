# -*- coding: utf-8 -*-
"""LOD 渲染通道一键核验脚本（替代多次 curl 弹窗审批）。

用法: python tests/verify_lod_channel.py
核验项:
  1. 后端是否在线
  2. 列表端点: has_lod / stream_url / stream_format / status
  3. 详情端点: has_lod（False = 旧代码未加载; True = 新代码已生效）
  4. lod-meta.json 是否可服务
"""
import json
import urllib.request

BASE = "http://127.0.0.1:8000"
MID = "35212bf2-e922-45fb-8f43-b0d90031631a"
EMAIL, PWD = "admin@web3d.com", "Admin123456"


def req(method, path, token=None, body=None):
    data = json.dumps(body).encode() if body else None
    r = urllib.request.Request(BASE + path, data=data, method=method)
    r.add_header("Content-Type", "application/json")
    if token:
        r.add_header("Authorization", "Bearer " + token)
    try:
        with urllib.request.urlopen(r, timeout=10) as resp:
            return resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, {}
    except Exception as e:
        return 0, {"_err": str(e)}


def pick(d):
    return d.get("data") if isinstance(d.get("data"), dict) else d


def main():
    # 1. 后端在线（401=需鉴权也算活着；冷启动竞态重试 3 次）
    code = 0
    for _ in range(3):
        code, _ = req("GET", "/api/v1/models?page_size=1")
        if code in (200, 401):
            break
    print("1) backend online:", "OK" if code in (200, 401) else f"FAIL HTTP={code}")
    if code not in (200, 401):
        return

    # 登录
    code, d = req("POST", "/api/v1/auth/login", body={"email": EMAIL, "password": PWD})
    token = (pick(d) or {}).get("access_token") or d.get("access_token") or ""
    print("   login:", "OK" if token else f"FAIL HTTP={code}")

    # 2. 列表端点
    code, d = req("GET", "/api/v1/models?page_size=500", token)
    items = d.get("data") or []
    hit = [x for x in items if x.get("id") == MID]
    if hit:
        m = hit[0]
        print("2) list  : has_lod=%s | stream_url=%s | stream_format=%s | status=%s"
              % (m.get("has_lod"), m.get("stream_url"), m.get("stream_format"), m.get("status")))
    else:
        print("2) list  : 模型不在列表中 (total=%s returned=%s)" % (d.get("total"), len(items)))

    # 3. 详情端点（has_lod=True 才证明新代码已加载）
    code, d = req("GET", "/api/v1/models/" + MID, token)
    m = pick(d) or {}
    print("3) detail: has_lod=%s | stream_url=%s | stream_format=%s"
          % (m.get("has_lod"), m.get("stream_url"), m.get("stream_format")))
    if m.get("has_lod"):
        print("   -> 新代码已加载 (models.py .parent 修复生效)")
    else:
        print("   -> 仍为旧代码：需重启后端（彻底杀掉 --reload 进程）加载 models.py 修复")

    # 4. lod-meta.json 可服务性
    su = (hit[0].get("stream_url") if hit else None) or m.get("stream_url") \
        or "/static-models/converted/lodtest/lod-meta.json"
    try:
        with urllib.request.urlopen(BASE + su, timeout=8) as resp:
            body = resp.read(200).decode(errors="ignore")
            print("4) lod-meta %s -> HTTP=%d type=%s" % (su, resp.status, resp.headers.get("Content-Type")))
            print("   head:", body[:120].replace("\n", " "))
    except Exception as e:
        print("4) lod-meta %s -> FAIL: %s" % (su, e))


if __name__ == "__main__":
    main()
