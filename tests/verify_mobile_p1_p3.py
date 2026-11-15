"""
手机端制作页 P1（抽帧起止时间）+ P3（模型抓取）端到端验证 —— 单脚本、单次运行。

为什么必须带**阴性对照**：
  "传了 time_start/time_end" 不等于"真的按区间抽了"。若后端忽略这两个参数，
  整段与区间的帧数会一样 ⇒ 断言必须成对：区间帧数 **显著少于** 整段帧数，
  且区间帧数落在预期区间内。只测一边=假绿。

覆盖：
  A. 抽帧起止时间（P1）：同一视频，整段 vs 2s~4s 区间，比对帧数
  B. 模型抓取（P3）：POST /grab 提交 → GET /grab/{id}/file 取单文件（字节数校验）
  C. 回归：既有 resolve / download / import 不受影响

用法：
  D:/HBuilderProjects/web3D/.venv312/Scripts/python.exe tests/verify_mobile_p1_p3.py
"""
import json
import os
import sys
import time
import urllib.request
import urllib.error

BASE = "http://127.0.0.1:8000"
API = BASE + "/api/v1"
PASS, FAIL = [], []


def ok(name, cond, detail=""):
    (PASS if cond else FAIL).append(name)
    print(("  ✓ " if cond else "  ✗ ") + name + ((" | " + str(detail)) if detail else ""))


def req(method, path, data=None, token=None, raw=False):
    url = path if path.startswith("http") else API + path
    headers = {}
    if token:
        headers["Authorization"] = "Bearer " + token
    body = None
    if data is not None:
        headers["Content-Type"] = "application/json"
        body = json.dumps(data).encode()
    r = urllib.request.Request(url, data=body, headers=headers, method=method)
    try:
        with urllib.request.urlopen(r, timeout=60) as resp:
            return resp.status, resp.read() if raw else json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        raw_body = e.read().decode()[:300]
        try:
            return e.code, json.loads(raw_body)
        except Exception:
            return e.code, {"detail": raw_body}


def post_multipart(path, fields, file_field, filename, content, token=None):
    """手写 multipart/form-data（零依赖 urllib）"""
    boundary = "----wbBoundary" + str(int(time.time() * 1000))
    body = b""
    for k, v in fields.items():
        body += ("--%s\r\n" % boundary).encode()
        body += ('Content-Disposition: form-data; name="%s"\r\n\r\n' % k).encode()
        body += ("%s\r\n" % v).encode()
    body += ("--%s\r\n" % boundary).encode()
    body += (
        'Content-Disposition: form-data; name="%s"; filename="%s"\r\n' % (file_field, filename)
    ).encode()
    body += b"Content-Type: video/mp4\r\n\r\n"
    body += content + b"\r\n"
    body += ("--%s--\r\n" % boundary).encode()

    headers = {"Content-Type": "multipart/form-data; boundary=" + boundary}
    if token:
        headers["Authorization"] = "Bearer " + token
    r = urllib.request.Request(API + path, data=body, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(r, timeout=120) as resp:
            return resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as e:
        return e.code, e.read().decode()[:300]


def make_test_video(path, seconds=5.0, fps=10.0):
    """用 OpenCV 生成一段已知时长/帧数的测试视频（后端本就依赖 cv2）"""
    try:
        import cv2
        import numpy as np
    except Exception as e:
        print("  ! 无法生成测试视频（cv2/numpy 不可用）: %s" % e)
        return None
    w = h = 64
    fourcc = cv2.VideoWriter_fourcc(*"mp4v")
    vw = cv2.VideoWriter(path, fourcc, fps, (w, h))
    if not vw.isOpened():
        print("  ! VideoWriter 打开失败")
        return None
    total = int(seconds * fps)
    for i in range(total):
        # 每帧颜色不同，便于确认确实抽到了不同的帧
        img = np.full((h, w, 3), (i * 5) % 256, dtype=np.uint8)
        vw.write(img)
    vw.release()
    if not os.path.exists(path) or os.path.getsize(path) == 0:
        return None
    return total


def submit_extract(token, video_bytes, fields):
    st, body = post_multipart(
        "/media/extract-frames", fields, "files", "wbtest.mp4", video_bytes, token=token
    )
    return st, body


def wait_extract(task_id, timeout=90):
    end = time.time() + timeout
    while time.time() < end:
        st, s = req("GET", "/media/tasks/" + task_id)
        if st == 200 and s.get("status") in ("done", "completed", "failed", "error"):
            return s
        time.sleep(1.0)
    return {"status": "timeout"}


def count_of(s):
    return s.get("count") or (len(s.get("frames") or []))


def main():
    print("=" * 70)
    print("手机端 P1（抽帧起止时间）+ P3（模型抓取）验证")
    print("=" * 70)

    # ── 登录 ──
    st, body = req("POST", "/auth/login", {"username": "admin", "password": "Admin123456"})
    if st != 200:
        print("✗ 登录失败 %s %s —— 后端未运行？" % (st, body))
        return 1
    token = body["data"]["access_token"]
    ok("后端登录", True)

    # ══════════ A. 抽帧起止时间（核心） ══════════
    print("\n[A] 抽帧起止时间（P1 核心）")
    vid = os.path.join(os.path.dirname(os.path.abspath(__file__)), "_wb_test_video.mp4")
    total_frames = make_test_video(vid, seconds=5.0, fps=10.0)
    if not total_frames:
        ok("生成测试视频", False, "跳过 A 段")
    else:
        ok("生成测试视频", True, "%d 帧 / 5.0s / 10fps" % total_frames)
        with open(vid, "rb") as f:
            video_bytes = f.read()

        # 对照组：整段（time_start=0, time_end=0 ⇒ 后端兜底到结尾），fps=2 ⇒ 约 10 帧
        st, body = submit_extract(token, video_bytes, {
            "output_format": "jpg", "frame_rate": "2", "max_frames": "50",
            "mode": "time", "time_start": "0", "time_end": "0",
        })
        ok("整段抽帧提交", st == 200, body if st != 200 else "")
        full = wait_extract(body.get("task_id")) if st == 200 else {}
        full_n = count_of(full)
        ok("整段抽帧完成", full.get("status") in ("done", "completed"),
           "status=%s 帧数=%s" % (full.get("status"), full_n))

        # 实验组：仅 2s~4s 区间，fps=2 ⇒ 约 4~5 帧
        st, body = submit_extract(token, video_bytes, {
            "output_format": "jpg", "frame_rate": "2", "max_frames": "50",
            "mode": "time", "time_start": "2", "time_end": "4",
        })
        ok("区间抽帧提交(2s~4s)", st == 200, body if st != 200 else "")
        part = wait_extract(body.get("task_id")) if st == 200 else {}
        part_n = count_of(part)
        ok("区间抽帧完成", part.get("status") in ("done", "completed"),
           "status=%s 帧数=%s" % (part.get("status"), part_n))

        # ★ 判据（成对，缺一即假绿）：
        ok("区间帧数 明显少于 整段帧数", part_n < full_n, "区间=%s 整段=%s" % (part_n, full_n))
        ok("区间帧数 落在 3~6（2s×2fps）", 3 <= part_n <= 6, "实际=%s" % part_n)
        ok("整段帧数 落在 8~12（5s×2fps）", 8 <= full_n <= 12, "实际=%s" % full_n)

        try:
            os.remove(vid)
        except Exception:
            pass

    # ══════════ B. 模型抓取（P3） ══════════
    print("\n[B] 模型抓取端点（P3）")
    # 知天下：此前已下载过 model.sog，grab 应幂等返回"已就绪"
    st, body = req("POST", "/settings/supersplat/grab",
                   {"model_id": "4xd0d792", "platform": "explorerglobal", "version": 1},
                   token=token)
    ok("grab 提交(知天下)", st == 200, body.get("message") if isinstance(body, dict) else body)
    task = (body or {}).get("task") or {}
    task_id = task.get("id")
    ok("grab 返回任务", bool(task_id), "task_id=%s" % task_id)

    if task_id:
        r = urllib.request.Request(
            API + "/settings/supersplat/grab/%s/file" % task_id,
            headers={"Authorization": "Bearer " + token},
        )
        try:
            with urllib.request.urlopen(r, timeout=120) as resp:
                data = resp.read()
                cl = resp.headers.get("Content-Length")
                cd = resp.headers.get("Content-Disposition")
                ok("grab 取件 HTTP 200", True, "bytes=%d" % len(data))
                ok("grab Content-Length 与实际一致", cl and int(cl) == len(data),
                   "CL=%s 实际=%d" % (cl, len(data)))
                ok("grab 带下载文件名", bool(cd) and "4xd0d792" in (cd or ""), cd)
                # SOG 魔数/体积：此前实测 30826689 字节
                ok("grab 文件体积合理(>1MB)", len(data) > 1024 * 1024, "%d bytes" % len(data))
        except urllib.error.HTTPError as e:
            detail = e.read().decode()[:200]
            if e.code == 202:
                ok("grab 取件 202（未就绪，属正常中间态）", True, detail)
            else:
                ok("grab 取件", False, "HTTP %s %s" % (e.code, detail))

    # ══════════ C. 回归（既有链路未受影响） ══════════
    print("\n[C] 回归：既有 SuperSplat / 解析链路")
    st, body = req("POST", "/settings/supersplat/resolve",
                   {"url": "https://superspl.at/s?id=30269d18"}, token=token)
    ok("resolve SuperSplat 仍可用", st == 200 and body.get("format_kind") == "standard",
       "format_kind=%s gaussians=%s" % (body.get("format_kind"), body.get("gaussian_count")))

    st, body = req("POST", "/settings/supersplat/resolve",
                   {"url": "https://3d.explorerglobal.cn/model/4xd0d792"}, token=token)
    ok("resolve 知天下仍可用", st == 200 and body.get("platform") == "explorerglobal",
       "platform=%s format=%s" % (body.get("platform"), body.get("format_kind")))

    st, body = req("GET", "/settings/supersplat/tasks?page=1&page_size=5", token=token)
    ok("任务列表仍可用", st == 200, "total=%s" % (body.get("total") if isinstance(body, dict) else "?"))

    print("\n" + "=" * 70)
    print("通过 %d / 失败 %d" % (len(PASS), len(FAIL)))
    if FAIL:
        print("失败项: " + ", ".join(FAIL))
    print("=" * 70)
    return 0 if not FAIL else 1


if __name__ == "__main__":
    sys.exit(main())
