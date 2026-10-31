# -*- coding: utf-8 -*-
"""
手机端三大能力（视频抽帧 / 模型抓取 / 格式转换）后端可达性实测（单脚本、零依赖、urllib）

目的：不靠读代码猜，直接打真后端，确认手机端前端能走通哪些、哪些被鉴权挡住。
用法：python tests/verify_mobile_pipeline.py
      可选：python tests/verify_mobile_pipeline.py http://192.168.2.5:8000 <admin_token>
"""
import json
import mimetypes
import os
import sys
import time
import urllib.error
import urllib.request
import uuid

_ARGS = [a for a in sys.argv[1:] if not a.startswith("--")]
BASE = _ARGS[0] if _ARGS else "http://192.168.2.5:8000"
TOKEN = _ARGS[1] if len(_ARGS) > 1 else ""
VIDEO = os.path.join("mobile-apps", "capacitor-app", "www", "test-artifacts", "probe-5s.mp4")

results = []


def req(method, path, body=None, headers=None, timeout=30, raw=False):
    url = path if path.startswith("http") else BASE + path
    h = dict(headers or {})
    if TOKEN and "Authorization" not in h:
        h["Authorization"] = "Bearer " + TOKEN
    data = None
    if body is not None:
        data = body if isinstance(body, bytes) else json.dumps(body).encode("utf-8")
        if "Content-Type" not in h:
            h["Content-Type"] = "application/json"
    r = urllib.request.Request(url, data=data, headers=h, method=method)
    try:
        with urllib.request.urlopen(r, timeout=timeout) as resp:
            payload = resp.read()
            info = {"status": resp.status, "len": len(payload),
                    "ctype": resp.headers.get("Content-Type", "")}
            if not raw:
                try:
                    info["json"] = json.loads(payload.decode("utf-8"))
                except Exception:
                    info["text"] = payload[:300].decode("utf-8", "ignore")
            return info
    except urllib.error.HTTPError as e:
        detail = e.read()[:300].decode("utf-8", "ignore")
        return {"status": e.code, "error": detail}
    except Exception as e:
        return {"status": 0, "error": str(e)}


def multipart(path, file_field, file_path, fields=None):
    """极简 multipart/form-data 构造（不依赖 requests）"""
    boundary = "----wb" + uuid.uuid4().hex
    parts = []
    for k, v in (fields or {}).items():
        parts.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n"
                      % (boundary, k, v)).encode("utf-8"))
    fname = os.path.basename(file_path)
    ctype = mimetypes.guess_type(fname)[0] or "application/octet-stream"
    with open(file_path, "rb") as f:
        content = f.read()
    parts.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"; filename=\"%s\"\r\n"
                  "Content-Type: %s\r\n\r\n" % (boundary, file_field, fname, ctype)).encode("utf-8"))
    parts.append(content)
    parts.append(("\r\n--%s--\r\n" % boundary).encode("utf-8"))
    body = b"".join(parts)
    return req("POST", path, body, {"Content-Type": "multipart/form-data; boundary=" + boundary},
               timeout=60)


def multipart_many(path, file_field, file_paths, fields=None):
    """多文件 multipart（训练端点 files[] 可多传）"""
    boundary = "----wb" + uuid.uuid4().hex
    parts = []
    for k, v in (fields or {}).items():
        parts.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"\r\n\r\n%s\r\n"
                      % (boundary, k, v)).encode("utf-8"))
    for p in file_paths:
        fname = os.path.basename(p)
        ctype = mimetypes.guess_type(fname)[0] or "application/octet-stream"
        with open(p, "rb") as f:
            content = f.read()
        parts.append(("--%s\r\nContent-Disposition: form-data; name=\"%s\"; filename=\"%s\"\r\n"
                      "Content-Type: %s\r\n\r\n" % (boundary, file_field, fname, ctype)).encode("utf-8"))
        parts.append(content)
        parts.append(b"\r\n")
    parts.append(("--%s--\r\n" % boundary).encode("utf-8"))
    body = b"".join(parts)
    return req("POST", path, body,
               {"Content-Type": "multipart/form-data; boundary=" + boundary}, timeout=60)


def rec(name, ok, info):
    results.append((name, ok, info))
    print(("  ✓ " if ok else "  ✗ ") + name + "  →  " + json.dumps(info, ensure_ascii=False)[:220])


print("\n=== 目标后端: %s | Token: %s ===" % (BASE, "已提供" if TOKEN else "未提供"))

# 1) 连通性
r = req("GET", "/api/v1/system/ping")
rec("ping 免鉴权可达", r.get("status") == 200, r)

# 2) 视频抽帧（手机端主链路，后端免鉴权）
if os.path.exists(VIDEO):
    r = multipart("/api/v1/media/extract-frames", "files", VIDEO, {
        "output_format": "jpg", "frame_rate": "2", "mode": "time",
        "time_start": "0", "time_end": "", "max_frames": "60",
    })
    ok = r.get("status") == 200 and (r.get("json") or {}).get("task_id")
    rec("抽帧提交（免鉴权）", ok, r)
    tid = (r.get("json") or {}).get("task_id") if ok else None
    if tid:
        for _ in range(40):
            time.sleep(1.0)
            s = req("GET", "/api/v1/media/tasks/%s" % tid)
            st = (s.get("json") or {}).get("status")
            if st in ("done", "completed", "failed", "error"):
                rec("抽帧任务完成", st in ("done", "completed"), s)
                j = s.get("json") or {}
                frames = j.get("frames") or []
                rec("产出帧数 > 0", len(frames) > 0, {"count": len(frames), "zip": j.get("zip_url")})
                if frames:
                    print("    帧结构样本: " + json.dumps(frames[0], ensure_ascii=False)[:300])
                    f0 = frames[0]
                    if isinstance(f0, dict):
                        f0 = f0.get("url") or f0.get("path") or f0.get("src") or f0.get("file") or ""
                    if f0 and not str(f0).startswith("http"):
                        f0 = BASE + str(f0)
                    fr = req("GET", f0, raw=True)
                    rec("单帧可下载（图片）", fr.get("status") == 200 and "image" in fr.get("ctype", ""), fr)
                if j.get("zip_url"):
                    zu = j["zip_url"] if j["zip_url"].startswith("http") else BASE + j["zip_url"]
                    zr = req("GET", zu, raw=True)
                    rec("ZIP 包可下载", zr.get("status") == 200, zr)
                break
        else:
            rec("抽帧任务完成", False, {"msg": "轮询超时"})
else:
    print("  - 跳过抽帧实测：找不到测试视频 " + VIDEO)

# 3) 模型抓取（需 Admin Token）
r = req("POST", "/api/v1/settings/supersplat/preview",
        {"model_id": "4xd0d792", "version": 1, "platform": "explorerglobal"})
rec("抓取-解析模型（%s）" % ("带 Token" if TOKEN else "无 Token"), r.get("status") == 200, r)

# 4) 格式转换（需 Admin Token 上传）
if os.path.exists(VIDEO):
    r = multipart("/api/v1/settings/model-convert/upload", "file", VIDEO,
                  {"target_format": "sog-lod", "quality": "standard"})
    rec("转换-上传（%s）" % ("带 Token" if TOKEN else "无 Token"), r.get("status") == 200, r)
    tid = (r.get("json") or {}).get("task_id")
    if tid:
        s = req("GET", "/api/v1/settings/model-convert/status/%s" % tid)
        rec("转换-状态查询", s.get("status") == 200, s)
        d = req("GET", "/api/v1/settings/model-convert/download/%s" % tid, raw=True)
        rec("转换-产物下载", d.get("status") == 200, d)

# 5) 训练（OpenSplat）：提交空文件 —— 期望 400（端点存在且免鉴权），401 则说明要 Token
r = req("POST", "/api/v1/generation/opensplat",
        b"", {"Content-Type": "multipart/form-data; boundary=----wbnofile"}, timeout=20)
# 空提交：400/422 都说明端点存在且**没被鉴权挡住**（401/403 才是要 Token）
rec("训练端点存在且免鉴权（400/422=是,401=要Token）", r.get("status") in (400, 422), r)
r = req("GET", "/api/v1/generation/status/opensplat_notexist", timeout=20)
rec("训练状态端点可达（404/200=是,401=要Token）", r.get("status") in (200, 404), r)
r = req("GET", "/api/v1/generation/download/opensplat_notexist", raw=True, timeout=20)
rec("训练产物下载端点可达（404=是,401=要Token）", r.get("status") in (200, 404), r)

# 6)（可选）真实提交一次训练：--train 才会跑，确认手机端调用不会 500
if "--train" in sys.argv:
    imgs = [os.path.join("mobile-apps", "capacitor-app", "www", "test-artifacts", n)
            for n in ("fx-mob-final.png", "fx-mob-open.png", "fx-mob-panel.png")]
    imgs = [p for p in imgs if os.path.exists(p)]
    if not imgs:
        print("  - 跳过：找不到测试图片")
    else:
        # 后端硬约束：至少 8 张不同角度（单图实测 400）⇒ 提交 8 张
        r = multipart_many("/api/v1/generation/opensplat", "files", imgs[:8],
                           {"device": "cpu", "num_threads": "4", "max_image_size": "1600",
                            "iters": "0", "ai_enabled": "1"})
        rec("训练提交（真）", r.get("status") == 200 and bool((r.get("json") or {}).get("uid")), r)
        uid = (r.get("json") or {}).get("uid")
        if uid:
            time.sleep(8)
            s = req("GET", "/api/v1/generation/status/%s" % uid)
            rec("训练状态查询（真）", s.get("status") == 200, s)
            print("    （训练较长，本脚本不等完成；uid=%s 可在 admin 端查看）" % uid)

print("\n=== 汇总 ===")
bad = [n for n, ok, _ in results if not ok]
print("通过 %d / %d" % (len(results) - len(bad), len(results)))
if bad:
    print("未通过：")
    for n in bad:
        print("  - " + n)
