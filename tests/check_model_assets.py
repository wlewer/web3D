# -*- coding: utf-8 -*-
"""校验 models_3d 中 model_url / thumbnail_url 的可达性。

要点：中文/空格路径必须先 unquote 再 quote 归一化后请求，否则裸 UTF-8 路径
会被服务端按 latin-1 解码成乱码而误报 404（浏览器会自动百分号编码，故不受影响）。

用法： .venv312\\Scripts\\python.exe tests\\check_model_assets.py
"""
import json
import urllib.error
import urllib.parse
import urllib.request

BASE = "http://localhost:8000"
EMAIL = "admin@web3d.com"
PASSWORD = "Admin123456"


def login() -> str:
    req = urllib.request.Request(
        BASE + "/api/v1/auth/login",
        data=json.dumps({"email": EMAIL, "password": PASSWORD}).encode("utf-8"),
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=20) as resp:
        return json.load(resp)["data"]["access_token"]


def get_models(token: str) -> list:
    req = urllib.request.Request(
        BASE + "/api/v1/models/?page=1&page_size=500",
        headers={"Authorization": "Bearer " + token},
    )
    with urllib.request.urlopen(req, timeout=30) as resp:
        payload = json.load(resp)
    return payload.get("data") or []


def normalize(url: str) -> str:
    """URL 归一化：已编码与未编码混用时统一为百分号编码。"""
    return urllib.parse.quote(urllib.parse.unquote(url), safe="/?#=&")


def head(url: str) -> int:
    full = url if url.startswith("http") else BASE + normalize(url)
    req = urllib.request.Request(full, method="HEAD")
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.status
    except urllib.error.HTTPError as exc:
        return exc.code
    except Exception:
        return 0


def main() -> None:
    token = login()
    models = get_models(token)
    print(f"models: {len(models)}")

    checked = 0
    bad = []
    for model in models:
        for key in ("model_url", "thumbnail_url"):
            url = model.get(key)
            if not url:
                continue
            checked += 1
            code = head(url)
            if code != 200:
                bad.append((code, key, model.get("name"), url))

    print(f"checked urls: {checked}")
    print(f"BAD: {len(bad)}")
    for code, key, name, url in bad:
        print(f"  [{code}] {key} | {name} | {url}")


if __name__ == "__main__":
    main()
