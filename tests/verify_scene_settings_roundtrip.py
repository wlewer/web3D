#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
场景级设置「编排 → 保存 → 重载 → 清单」存活探针（M0 验收件）
================================================================

为什么先有这份探针：
  计划里要给悬浮层加三个场景级设置（panel.cullM / cards / overlay / twin）。
  在动手之前必须先证明一件事 —— **这个仓里"编辑器设了值但清单里没有"这类断链
  是能被抓住的**，否则新加的设置会重演 panelCullM 的命运。

它查的是整条真源链，不是某一环：
  ① PUT /scenes/{id} 的载荷 → 是否落库（scenes.data JSON 列）
  ② GET /scenes/{id}      → 是否回读（刷新不重置）
  ③ GET /scenes/{id}/manifest → 是否进清单（前台唯一可读面）
  ④ panelCullM 专项：后端 scene_manifest.py 读的是 `getattr(scene,"panelCullM")`，
     而 Scene 表根本没有这一列 → 断言这个键**当前必然拿不到**，拿到才算修好。

用法（Windows 下务必带 PYTHONIOENCODING=utf-8，否则中文输出按 GBK 编码会中断脚本）：
  PYTHONIOENCODING=utf-8 py tests/verify_scene_settings_roundtrip.py
退出码：0=全部通过；1=有 FAIL（明细见 stdout 与 tests/_scene_settings_roundtrip.json）
"""
import json
import os
import sys
import urllib.error
import urllib.request

BASE = os.environ.get("WEB3D_API", "http://127.0.0.1:8000")
API = BASE + "/api/v1"
REPORT = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_scene_settings_roundtrip.json")

# 与前端 scene-composer/api.ts saveScene 的载荷键同构（见该函数 body 字面量）
CULL_M = 12.0
CARDS = [
    {
        "id": "crd-probe-1",
        "instanceId": None,
        "anchor": [1.0, 1.5, -2.0],
        "kind": "gauge",
        "title": "R2辊道温度",
        "sizePx": {"w": 88, "h": 88},
        "priority": 30,
        "unit": "\u2103",
        "thresholds": [35, 40],
        "binding": {"datasourceId": "", "fields": [], "refreshMs": 5000, "resource": "/app/probe.png"},
    }
]
OVERLAY = {"panelMode": "overlay", "cardMode": "overlay", "cullPx": 220}
TWIN = {
    "defaultSpaceId": "sp-inspect",
    "spaces": [
        {"id": "sp-inspect", "name": "点检作业", "walk": {"speedMps": 1.6}, "showCards": ["crd-probe-1"]}
    ],
}


def _req(path, method="GET", body=None, token=None):
    data = None if body is None else json.dumps(body).encode("utf-8")
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(API + path, data=data, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, json.loads(resp.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")
        try:
            return e.code, json.loads(raw or "{}")
        except Exception:
            return e.code, {"_raw": raw[:400]}
    except urllib.error.URLError as e:
        return 0, {"_err": str(e)}


def login():
    st, r = _req("/auth/login", "POST", {"username": "admin", "password": "Admin123456"})

    def find(o):
        if isinstance(o, dict):
            for k, v in o.items():
                if k in ("access_token", "token") and isinstance(v, str):
                    return v
                got = find(v)
                if got:
                    return got
        elif isinstance(o, list):
            for it in o:
                got = find(it)
                if got:
                    return got
        return None

    return st, find(r), r


def main():
    print("=" * 78)
    print("scene settings roundtrip probe  (M0)")
    print("=" * 78)

    st, token, raw = login()
    if not token:
        print(f"[ABORT] login failed status={st} body={json.dumps(raw, ensure_ascii=False)[:200]}")
        print("        backend must be running on " + BASE)
        return 2

    st, created = _req("/scenes", "POST", {"name": "ZZ-探针-场景设置存活"}, token)
    doc = created.get("data") or {}
    scene_id = doc.get("id")
    if not scene_id:
        print(f"[ABORT] create scene failed status={st} body={json.dumps(created, ensure_ascii=False)[:300]}")
        return 2
    version = doc.get("version", 1)
    print(f"[setup] scene={scene_id} version={version}")

    # —— ① 保存：载荷与前端 saveScene 同构（data 是既有预留 JSON 列，零迁移）——
    save_body = {
        "name": "ZZ-探针-场景设置存活",
        "status": "draft",
        "version": version,
        "panels": [
            {
                "id": "pnl-probe-1",
                "title": "探针面板",
                "instanceId": None,
                "anchor": [0.0, 1.4, 0.0],
                "size": {"w": 0.66, "h": 0.4},
                "component": "kpi",
                "binding": {"datasourceId": "", "fields": [], "refreshMs": 5000, "resource": "/app/probe.png"},
            }
        ],
        "data": {"panel": {"cullM": CULL_M}, "cards": CARDS, "overlay": OVERLAY, "twin": TWIN},
        # 现状镜像：前端 doc.panelCullM 是**顶层字段**，saveScene 载荷里根本没有它 ——
        # 这里照发一遍，用来证明「后端读 scene.panelCullM」这条路是死的（列不存在）。
        "panelCullM": CULL_M,
    }
    st, saved = _req(f"/scenes/{scene_id}", "PUT", save_body, token)
    print(f"[1/4] PUT /scenes  -> {st}")
    if st >= 400:
        print(f"      body={json.dumps(saved, ensure_ascii=False)[:400]}")

    # —— ② 回读 ——
    st, fetched = _req(f"/scenes/{scene_id}", "GET", None, token)
    rd = fetched.get("data") or {}
    back = rd.get("data") or {}
    print(f"[2/4] GET /scenes  -> {st}")

    # —— ③ 清单 ——
    st, mf = _req(f"/scenes/{scene_id}/manifest", "GET", None, token)
    manifest = mf.get("data") or {}
    print(f"[3/4] GET /scenes/manifest -> {st}")

    # —— ④ 清理（软删，别在库里留探针垃圾）——
    st_del, _ = _req(f"/scenes/{scene_id}", "DELETE", None, token)
    print(f"[4/4] DELETE /scenes -> {st_del}")

    checks = [
        # 通道本身必须是活的：data 列能存能读，否则后面所有 FAIL 都无从归因
        ("read-back  data.panel.cullM", (back.get("panel") or {}).get("cullM") == CULL_M,
         f"got={json.dumps(back.get('panel'), ensure_ascii=False)}"),
        ("read-back  data.cards[0].id", (back.get("cards") or [{}])[0].get("id") == "crd-probe-1",
         f"n={len(back.get('cards') or [])}"),
        ("read-back  data.overlay.panelMode", (back.get("overlay") or {}).get("panelMode") == "overlay",
         f"got={json.dumps(back.get('overlay'), ensure_ascii=False)}"),
        ("read-back  data.twin.spaces", len((back.get("twin") or {}).get("spaces") or []) == 1,
         f"got={json.dumps(back.get('twin'), ensure_ascii=False)[:120]}"),
        # 清单是前台唯一可读面 —— 到不了这里，编辑器设了也等于没设
        ("manifest   panelCullM == 12", manifest.get("panelCullM") == CULL_M,
         f"got={manifest.get('panelCullM')!r}  (backend reads scene.panelCullM; column does not exist)"),
        ("manifest   cards present", isinstance(manifest.get("cards"), list) and len(manifest["cards"]) == 1,
         f"got={json.dumps(manifest.get('cards'), ensure_ascii=False)[:120]}"),
        ("manifest   overlay present", isinstance(manifest.get("overlay"), dict),
         f"got={json.dumps(manifest.get('overlay'), ensure_ascii=False)[:120]}"),
        ("manifest   twin present", isinstance(manifest.get("twin"), dict),
         f"got={json.dumps(manifest.get('twin'), ensure_ascii=False)[:120]}"),
        # 面板本身必须进清单（cullM 只在有面板时出键，先确认这个前提成立）
        ("manifest   panels[0].id", (manifest.get("panels") or [{}])[0].get("id") == "pnl-probe-1",
         f"n={len(manifest.get('panels') or [])}"),
    ]

    print("-" * 78)
    failed = 0
    for name, ok, detail in checks:
        print(f"  {'PASS' if ok else 'FAIL'}  {name:<32} {'' if ok else '-> ' + detail}")
        failed += 0 if ok else 1
    print("-" * 78)

    with open(REPORT, "w", encoding="utf-8") as f:
        json.dump(
            {
                "sceneId": scene_id,
                "readBack": back,
                "manifestKeys": sorted(manifest.keys()),
                "manifest": {k: manifest.get(k) for k in ("panelCullM", "panels", "cards", "overlay", "twin")},
                "checks": [{"name": n, "ok": bool(o), "detail": d} for n, o, d in checks],
                "failed": failed,
            },
            f, ensure_ascii=False, indent=2,
        )
    print(f"report -> {REPORT}")

    if failed:
        print(f"RESULT: {failed} FAIL")
        return 1
    print("RESULT: ALL PASS")
    return 0


if __name__ == "__main__":
    sys.exit(main())
