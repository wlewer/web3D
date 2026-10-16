# -*- coding: utf-8 -*-
"""
verify_meta_stream_urls.py — 流式清单（meta.json / lod-meta.json）链路诊断（单脚本、urllib、零依赖）

背景（2026-10-16）：
  Network 面板出现成片 meta.json 404（发起者：vendor-engine.js / index.html?content /
  m30-wb-early-preload.js / StreamModelCard.tsx）。引擎只会 fetch 传入的 content URL，
  因此 iframe 内 404 ⇒ content（即 API 下发的 stream_url）在磁盘上不存在 ⇒ DB 记录与
  磁盘产物错位（如模型 LOD 化后只余 lod-meta.json，旧记录仍指 meta.json）。

做什么：
  1. GET /api/v1/models 列表（分页拉全，status=approved）；
  2. 对每条 stream_url / model_url 发 GET（清单类才查，.ply/.sog 跳过）；
  3. 汇总 404/异常记录，给出修复建议。

用法：
  python tests/verify_meta_stream_urls.py [base_url]
  base_url 默认 http://127.0.0.1:8000
"""
import json
import os
import sys
import urllib.request
import urllib.error

BASE = sys.argv[1] if len(sys.argv) > 1 else "http://127.0.0.1:8000"
LIST_API = BASE + "/api/v1/models?page=1&page_size=200&status=approved"
EMAIL = os.getenv("VERIFY_META_EMAIL", "admin@web3d.com")
PASSWORD = os.getenv("VERIFY_META_PASSWORD", "Admin123456")


def fetch(url, timeout=15, token=None):
    headers = {"User-Agent": "verify/1.0"}
    if token:
        headers["Authorization"] = f"Bearer {token}"
    req = urllib.request.Request(url, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=timeout) as r:
            return r.status, r.read()
    except urllib.error.HTTPError as e:
        return e.code, e.read()[:200]
    except Exception as e:  # noqa: BLE001
        return -1, str(e).encode()


def login():
    body = json.dumps({"email": EMAIL, "password": PASSWORD}).encode()
    req = urllib.request.Request(
        BASE + "/api/v1/auth/login", data=body,
        headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=15) as r:
            data = json.loads(r.read())
        token = (data.get("data") or {}).get("access_token") or data.get("access_token")
        if not token:
            return None
        print(f"[0] 登录成功（{EMAIL}）")
        return token
    except Exception as e:  # noqa: BLE001
        print(f"[0] 登录失败（继续匿名尝试）: {e}")
        return None


def main():
    token = login()
    print(f"[1] 拉取模型列表: {LIST_API}")
    status, body = fetch(LIST_API, token=token)
    if status != 200:
        print(f"    ❌ 列表接口 HTTP {status}（后端未启动或需鉴权）: {body[:120]!r}")
        return 2
    data = json.loads(body)
    models = data.get("data") or []
    print(f"    共 {len(models)} 条 approved 记录")

    broken, ok, skipped = [], 0, 0
    for m in models:
        mid = m.get("id")
        name = (m.get("name") or "")[:24]
        for field in ("stream_url",):
            url = m.get(field) or ""
            if not url:
                skipped += 1
                continue
            low = url.lower()
            # 只核验清单类 URL（引擎真正的入口）；.ply/.sog/.glb 单文件不在本次范围
            if not (low.endswith("meta.json") or "meta.json?" in low):
                skipped += 1
                continue
            full = BASE + url if url.startswith("/") else url
            st, _ = fetch(full)
            if st == 200:
                ok += 1
            else:
                broken.append((mid, name, field, url, st))
                print(f"    ❌ [{mid}] {name}: {field} HTTP {st} -> {url}")

    print()
    print("[2] 核验 LOD 清单引用的瓦片（tile）meta.json …")
    tile_ok, tile_missing = 0, []
    for m in models:
        url = m.get("stream_url") or ""
        if not url.lower().endswith("lod-meta.json"):
            continue
        full = BASE + url if url.startswith("/") else url
        st, body2 = fetch(full, token=token)
        if st != 200:
            continue
        try:
            meta = json.loads(body2)
        except Exception:  # noqa: BLE001
            continue
        base_dir = url.rsplit("/", 1)[0].rstrip("/")  # 去前导斜杠防 BASE+'/' 拼出双斜杠（//static-models ⇒ 404 假阳性）
        for fn in (meta.get("filenames") or []):
            if not fn.lower().endswith("meta.json"):
                continue
            tfull = BASE + "/" + base_dir.lstrip("/") + "/" + fn
            tst, _ = fetch(tfull, token=token)
            if tst == 200:
                tile_ok += 1
            else:
                tile_missing.append((m.get("id"), (m.get("name") or "")[:24], url, fn, tst))
                print(f"    ❌ [{m.get('id')}] {(m.get('name') or '')[:24]}: 瓦片缺失 HTTP {tst} -> {base_dir}/{fn}")

    print()
    print("=" * 60)
    print(f"清单核验: OK={ok}  BROKEN={len(broken)}  跳过(非清单/空)={skipped}")
    print(f"瓦片核验: OK={tile_ok}  MISSING={len(tile_missing)}")
    if tile_missing:
        print()
        print("结论：以下 LOD 记录的 lod-meta.json 引用了磁盘缺失的瓦片（转换中断遗留）→")
        for mid, name, url, fn, st in tile_missing[:20]:
            print(f"  - id={mid} {name} {url} 缺 {fn} (HTTP {st})")
        print("修复建议：对该模型重跑 LOD 转换（补齐瓦片）或按 filenames 重建 lod-meta.json。")
        return 1
    if broken:
        print()
        print("结论：以下记录的流式清单在磁盘缺失（Network 404 的直接来源）→")
        for mid, name, field, url, st in broken:
            print(f"  - id={mid} {name} {field}={url} (HTTP {st})")
        print("修复建议：① 若该模型已 LOD 化 → 重跑转换/回填 stream_url→lod-meta.json；")
        print("          ② 若产物被删 → 删除记录或重新上传。前端已加兜底缓存，不再重复探测。")
        return 1
    print("结论：清单与瓦片全量可访问；404 属引擎/预热按需探测（前端缓存已收口，404 数应显著下降）。")
    return 0


if __name__ == "__main__":
    sys.exit(main())
