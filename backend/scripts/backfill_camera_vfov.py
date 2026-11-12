"""
一次性数据归一：给已存 camera_params 补 vfov（纵向 FOV），口径 = 当年那张海报的实际裁切。

背景（2026-11-12 事故）：
  引擎老实现把 fov 当**横向**用（宽画面），而海报是抓拍那一帧（多为宽/方）。
  前台宽屏若仍按横向理解，纵向可视范围会缩水 ⇒ 模型被放大（后台全身、前台半身）。
  新保存的快照已自带 vfov；**历史库没有**，只能从"海报宽高比"反推：

      vfov = 2·atan( tan(fov/2) / aspect )      (aspect = 海报宽/高，横向口径)
      vfov = fov                                 (海报为竖图：当年 fov 就是纵向)

  方形海报 aspect=1 ⇒ vfov=fov（与旧行为一致，零变化）。

用法：
  python scripts/backfill_camera_vfov.py            # 只打印将要改的内容（默认 dry-run）
  python scripts/backfill_camera_vfov.py --apply    # 真写库（走 POST /models/{id}/camera）
"""
import json
import math
import sys
from pathlib import Path

import requests
from PIL import Image

HERE = Path(__file__).resolve().parent
BACKEND = HERE.parent
ROOT = BACKEND.parent
API = "http://127.0.0.1:8000/api/v1"
TOKEN = json.loads((BACKEND / "_ui_token_wizard.json").read_text(encoding="utf-8"))["access_token"]
HEADERS = {"Authorization": f"Bearer {TOKEN}"}

APPLY = "--apply" in sys.argv


def poster_size(url: str):
    """thumbnail_url(如 /app/covers/xxx_thumb.jpg) → (w, h)；找不到返回 None"""
    if not url:
        return None
    p = url.split("?")[0]
    if p.startswith("/app/"):
        p = p[len("/app/"):]
    elif p.startswith("http"):
        return None
    f = BACKEND / "static" / p.lstrip("/")
    if not f.exists():
        return None
    try:
        with Image.open(f) as im:
            return im.size
    except Exception:
        return None


def vfov_from(fov: float, aspect: float) -> float:
    if aspect is None or aspect <= 0:
        return fov
    if aspect < 1.0:  # 竖版海报：当年 fov 就是纵向
        return fov
    return math.degrees(2 * math.atan(math.tan(math.radians(fov) / 2) / aspect))


def main():
    models = []
    page = 1
    while True:
        r = requests.get(f"{API}/models", params={"page": page, "page_size": 100}, headers=HEADERS, timeout=30)
        r.raise_for_status()
        d = r.json()
        models.extend(d.get("data") or [])
        if page * 100 >= (d.get("total") or 0):
            break
        page += 1

    todo = []
    for m in models:
        raw = m.get("cameraParams") or m.get("camera_params")
        if not raw:
            continue
        try:
            cam = json.loads(raw) if isinstance(raw, str) else raw
        except Exception:
            continue
        if not isinstance(cam, dict):
            continue
        if isinstance(cam.get("vfov"), (int, float)):
            continue  # 已有
        # 老格式 {position,target,zoom}：无 fov，按引擎默认横向 75 反推
        fov = cam.get("fov") if isinstance(cam.get("fov"), (int, float)) else cam.get("f")
        has_angles = isinstance(cam.get("angles"), list) or isinstance(cam.get("a"), list)
        has_target = isinstance(cam.get("target"), list) and isinstance(cam.get("position"), list)
        # 两种可归一：① 已存 fov ② 老格式 position+target（无 fov，按引擎默认横向 75 反推）
        if not isinstance(fov, (int, float)) and not has_target:
            continue
        size = poster_size(m.get("thumbnailUrl") or m.get("thumbnail_url") or "")
        aspect = (size[0] / size[1]) if size else None
        base_fov = fov if isinstance(fov, (int, float)) else 75.0
        vf = vfov_from(base_fov, aspect if aspect else 1.0)
        cam2 = dict(cam)
        if not isinstance(cam2.get("fov"), (int, float)):
            cam2["fov"] = base_fov
        cam2["vfov"] = round(vf, 4)
        cam2.setdefault("hfov", True if (aspect or 1) >= 1 else False)
        todo.append((m, cam, cam2, aspect))

    print(f"待归一 {len(todo)} 条 / 共 {len(models)} 条模型")
    for m, old, new, aspect in todo:
        print(f"  {m.get('name')}: posterAspect={aspect and round(aspect, 2)} "
              f"fov={old.get('fov') or old.get('f')} → vfov={new['vfov']}")
    if not APPLY:
        print("\n(dry-run；加 --apply 才写库)")
        return
    ok = 0
    for m, old, new, _a in todo:
        r = requests.post(f"{API}/models/{m['id']}/camera",
                          json={"camera_params": json.dumps(new, ensure_ascii=False)},
                          headers=HEADERS, timeout=30)
        if r.ok:
            ok += 1
        else:
            print("  FAIL", m.get("name"), r.status_code, r.text[:120])
    print(f"已写库 {ok}/{len(todo)}")


if __name__ == "__main__":
    main()
