"""
碰撞与「第 2 步姿态/地面」的接线证明（不跑 GPU、秒级）。

验证三件事：
  1. modelTransform（rotation + **position** + scale）确实被烘焙进碰撞生成参数 ——
     这是"第 2 步把坐标/高低调好，碰撞就更准"的前提；
  2. ground_y（第 2 步网格地面）被 sanitize_opts 原样保留（不会被默认值覆盖/夹掉）；
  3. 无 modelTransform 时退回默认 Rz180（历史口径不变）。

用法：PYTHONPATH=. python scripts/verify_collision_pose.py
"""
import asyncio
import json
import sys
import math
from pathlib import Path

import requests

BACKEND = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(BACKEND))

from app.services.collision_convert import _display_transform, _to_world, detect_scene_type, sanitize_opts  # noqa: E402

API = "http://127.0.0.1:8000/api/v1"
TOKEN = json.loads((BACKEND / "_ui_token_wizard.json").read_text(encoding="utf-8"))["access_token"]
H = {"Authorization": f"Bearer {TOKEN}", "Content-Type": "application/json"}
NAME = "碰撞姿态验收"


def mk_model(transform=None):
    body = {
        "name": NAME, "category": "other", "format": "sog",
        "model_url": "/static-models/ztx/11/11/%E5%85%84%E5%A6%B9%E4%BF%A9.sog", "file_size": 1,
    }
    if transform is not None:
        body["metadata_json"] = {"renderConfig": {"modelTransform": transform}}
    r = requests.post(f"{API}/models/", headers=H, json=body, timeout=30)
    r.raise_for_status()
    d = r.json()
    if not d.get("id"):
        raise RuntimeError(f"创建失败: {r.text[:200]}")
    return d["id"]


def del_model(mid):
    requests.delete(f"{API}/models/{mid}", headers=H, timeout=30)


async def main():
    checks = []
    def ok(name, cond, extra=""):
        checks.append((name, bool(cond), extra))

    # ---- A. 带姿态（rotation 90° + position 抬高 2m + scale 1.5）----
    mid = mk_model({"rotation": [0, 0, math.radians(90)], "position": [0, 2, 0], "scale": 1.5})
    try:
        tf = await _display_transform(mid)
        cli = tf.get("cli") or []
        joined = " ".join(cli)
        ok("碰撞读取到自定义 modelTransform", tf.get("source") == "modelTransform", json.dumps(tf.get("euler")))
        ok("位置被烘焙（-t 0,2,0）", "-t" in cli and any(x.startswith("0,2,0") for x in cli), joined)
        ok("缩放被烘焙（-s 1.5）", any(x == "1.5" for x in cli), joined)
        ok("旋转被烘焙（有 -r）", "-r" in cli, joined)
        # 真正作用到几何：w = R·(k·p) + t
        pts = _to_world([[0.0, 0.0, 0.0], [1.0, 0.0, 0.0]], tf)
        ok("几何点被平移到世界系（原点 → 0,2,0）", pts[0] == (0.0, 2.0, 0.0), str(pts[0]))
        ok("几何点被旋转+缩放（1,0,0 → 0,3.5,0）", pts[1] == (0.0, 3.5, 0.0), str(pts[1]))
    finally:
        del_model(mid)

    # ---- B. 无姿态：退回默认 Rz180、不烘任何 CLI 参数 ----
    mid2 = mk_model(None)
    try:
        tf2 = await _display_transform(mid2)
        ok("无 modelTransform ⇒ 默认 Rz180 且不烘参数",
           tf2.get("source") == "默认Rz180" and not tf2.get("cli"), json.dumps(tf2.get("cli")))
    finally:
        del_model(mid2)

    # ---- C. 场景类型判定（上传向导据此自动关闭"需要碰撞"）----
    ok("单体小模型(3×2.2×3m) ⇒ object（无需碰撞）", detect_scene_type({}, [3, 2.2, 3]) == "object",
       detect_scene_type({}, [3, 2.2, 3]))
    ok("房间(12×3×9m) ⇒ indoor（需要碰撞）", detect_scene_type({}, [12, 3, 9]) == "indoor",
       detect_scene_type({}, [12, 3, 9]))
    ok("大场景(80×20×40m) ⇒ outdoor", detect_scene_type({}, [80, 20, 40]) == "outdoor",
       detect_scene_type({}, [80, 20, 40]))
    ok("尺寸读不出 ⇒ 保守判 outdoor（不误关）", detect_scene_type({}, None) == "outdoor")

    # ---- D. ground_y / 体素 / 填充模式原样下发 ----
    o = sanitize_opts({"voxel_size": 0.13, "fill_mode": "auto", "ground_y": 2.632})
    ok("ground_y 被保留（第 2 步地面）", o.get("ground_y") == 2.632, json.dumps({k: o.get(k) for k in ("ground_y", "voxel_size", "fill_mode")}))
    ok("voxel_size/fill_mode 原样", o.get("voxel_size") == 0.13 and o.get("fill_mode") == "auto", "")

    print("\n===== COLLISION POSE CHECKLIST =====")
    for n, p, e in checks:
        print("PASS" if p else "FAIL", "-", n, f"| {e}" if e else "")
    print(json.dumps({"pass": sum(1 for c in checks if c[1]), "total": len(checks)}))
    return 0 if all(c[1] for c in checks) else 1


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
