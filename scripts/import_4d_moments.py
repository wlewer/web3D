#!/usr/bin/env python3
"""把 4D 录制 ZIP 按“时刻”拆成动作包并排队训练（本地 CPU 标准配方）。

输入：4d-<Model>-*.zip（images/cam_XX/MMMMM.png + metadata.json，含每帧 position/target/up）
行为：
  1. 每个 moment 取 24 机位帧 + 位姿 → POST /opensplat/import-frames
     （带 model_key / family_key / profile_id → 会话直接归属模型档案）
  2. 全部导入后 POST /opensplat/cpu-native/queue（960/1000/densify800/hull）
  3. 映射落盘 models/opensplat/_imports/_4d_moments_<model>.json

用法：
  .venv312/Scripts/python.exe scripts/import_4d_moments.py <zip> --profile RobotExpressive [--moments 0-19] [--enqueue]
  iters 默认自动：24v=1000，48v=1500（可用 --iters 覆盖）
"""
import argparse
import io
import json
import math
import sys
import zipfile
from pathlib import Path

import httpx

ROOT = Path(__file__).resolve().parents[1]
API = "http://127.0.0.1:8000"


def mint_token() -> str:
    import os
    from dotenv import load_dotenv
    load_dotenv(ROOT / "backend" / ".env")
    sys.path.insert(0, str(ROOT / "backend"))
    from app.core.security import create_access_token
    return create_access_token({"sub": "f678f785-d65a-4b02-a841-f4ae026f3d8a", "username": "admin"})


def parse_range(spec: str, total: int, meta: dict | None = None) -> list[int]:
    if not spec:
        return list(range(total))
    if spec.startswith("fit"):
        # fitN：只在 clip 实际时长内均匀取 N 个时刻（短片段不取到动作结束后的重复姿态）
        try:
            n = max(1, int(spec[3:] or "4"))
        except ValueError:
            n = 4
        motion = (meta or {}).get("motion") or {}
        fps = float((meta or {}).get("timeline_fps") or 10)
        _a = float(motion.get("clip_start_sec") or 0)
        _b = float(motion.get("clip_end_sec") or 0)
        # 时刻只能取动画真实存在的区间：录制窗口（end-start）常是 2s，
        # 但短动作（Jump 0.71s 等）超出时视口会把姿态钳在末帧 → 采到重复帧。
        _win = (_b - _a) if _b > _a else 0.0
        _dur = float(motion.get("clip_duration_sec") or 0)
        clip_dur = min(x for x in (_win, _dur) if x > 0) if (_win > 0 or _dur > 0) else 0.0
        max_mom = total - 1
        if clip_dur > 0:
            max_mom = min(max_mom, max(0, int(math.floor(clip_dur * fps))))
        if max_mom <= 0:
            return [0]
        m = min(n, max_mom + 1)
        if m == 1:
            return [max_mom // 2]
        return sorted({round(i * max_mom / (m - 1)) for i in range(m)})
    if spec.startswith("auto"):
        try:
            n = max(1, int(spec[4:] or "4"))
        except ValueError:
            n = 4
        if total <= n:
            return list(range(total))
        if n == 1:
            return [total // 2]
        return sorted({round(i * (total - 1) / (n - 1)) for i in range(n)})
    out: list[int] = []
    for part in spec.split(","):
        part = part.strip()
        if "-" in part:
            a, b = part.split("-", 1)
            out.extend(range(int(a), int(b) + 1))
        elif part:
            out.append(int(part))
    return sorted({i for i in out if 0 <= i < total})


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("zip_path")
    ap.add_argument("--profile", default="RobotExpressive")
    ap.add_argument("--moments", default="")
    ap.add_argument("--enqueue", action="store_true")
    ap.add_argument("--iters", type=int, default=0)
    ap.add_argument("--res", type=int, default=960)
    ap.add_argument("--version", default="", help="版本标签，写入 manifest.version（如 V2）")
    args = ap.parse_args()

    z = zipfile.ZipFile(args.zip_path)
    meta = json.loads(z.read("metadata.json"))
    rig = meta.get("rig") or {}
    width, height, fov = int(meta.get("width") or 1920), int(meta.get("height") or 1080), float(meta.get("fovDeg") or 50)
    frames = meta.get("frames") or []
    moment_count = int(rig.get("moment_count") or 1)
    cams = int(rig.get("camera_count") or 24)
    motion = meta.get("motion") or {}
    clip = (motion.get("clip_name") or "clip").strip() or "clip"
    moments = parse_range(args.moments, moment_count, meta)
    # 录制 provenance：真实存在才写，缺失留空，不猜
    timeline_fps = meta.get("timeline_fps") or meta.get("fps") or 0
    duration_sec = meta.get("duration_sec") or motion.get("clip_duration_sec") or 0
    has_alpha_mask = bool(
        meta.get("has_alpha_mask")
        or (meta.get("capture") or {}).get("has_alpha_mask")
        or (meta.get("camera") or {}).get("has_alpha_mask")
    )
    resolution = f"{width}x{height}"
    iters = args.iters if args.iters > 0 else (1500 if cams >= 48 else 1000)
    print(f"zip={Path(args.zip_path).name} clip={clip} cams={cams} moments={moments} iters={iters}")

    tok = mint_token()
    h = {"Authorization": f"Bearer {tok}"}
    with httpx.Client(base_url=API, timeout=300, trust_env=False) as c:
        prof = None
        allp = c.get("/api/v1/orbit-capture/profiles", headers=h).json()
        for p in allp if isinstance(allp, list) else []:
            if (p.get("model_name") or "").strip().lower() == args.profile.lower():
                prof = p
                break
        profile_id = (prof or {}).get("id") or ""
        print(f"profile={args.profile} id={profile_id or '(未找到，仅按 model_key 归属)'}")

        by_moment: dict[int, list[dict]] = {}
        for f in frames:
            by_moment.setdefault(int(f["moment"]), []).append(f)

        mapping = []
        for m in moments:
            items = sorted(by_moment.get(m, []), key=lambda x: str(x["cam_id"]))
            if len(items) < 2:
                print(f"跳过 moment {m}: 帧不足 {len(items)}")
                continue
            files = []
            images = []
            for it in items:
                data = z.read("images/" + it["file"])
                name = f"{it['cam_id']}.png"
                files.append(("files", (name, io.BytesIO(data), "image/png")))
                images.append({
                    "name": name,
                    "position": it["position"],
                    "target": it["target"],
                    "up": it.get("up") or [0, 1, 0],
                })
            poses = {"images": images, "width": width, "height": height, "fovDeg": fov}
            meta_form = {
                "sceneId": f"{args.profile.lower()}-{clip.lower()}",
                "modelUrl": args.profile,
                "note": (f"{clip} S{int(motion.get('segment_index')) + 1} m{m:02d}"
                          if int(motion.get("segment_index") or 0) > 0 else f"{clip} m{m:02d}"),
                "clip": clip,
                "source_zip": Path(args.zip_path).name,
                "segment_index": motion.get("segment_index"),
                "segment_count": motion.get("segment_count"),
                "moment": str(m),
                "cams": cams,
                "one_action_per_zip": True,
                "source": "orbit-capture",
                "fps": float(timeline_fps) if timeline_fps else None,
                "moments": moment_count,
                "duration_sec": float(duration_sec) if duration_sec else None,
                "resolution": resolution,
                "has_alpha_mask": has_alpha_mask,
                "clip_start_sec": motion.get("clip_start_sec"),
                "clip_end_sec": motion.get("clip_end_sec"),
                "temporal_sequence": True,
            }
            if args.version:
                meta_form["version"] = args.version
            data = {
                "meta": json.dumps(meta_form, ensure_ascii=False),
                "poses": json.dumps(poses),
                "model_key": args.profile.lower(),
                "family_key": f"{args.profile.lower()}-{clip.lower()}",
            }
            if profile_id:
                data["profile_id"] = profile_id
            r = c.post("/api/v1/generation/opensplat/import-frames", data=data, files=files, headers=h)
            if r.status_code != 200:
                print(f"moment {m} 导入失败 {r.status_code}: {r.text[:200]}")
                continue
            imp = (r.json() or {}).get("uid") or (r.json().get("data") or {}).get("uid")
            mapping.append({"moment": m, "import_uid": imp, "clip": clip,
                            "version": args.version})
            print(f"moment {m:02d} -> {imp}")

        out_dir = ROOT / "models" / "opensplat" / "_imports"
        out_dir.mkdir(parents=True, exist_ok=True)
        out_file = out_dir / f"_4d_moments_{args.profile}.json"
        merged: dict[int, dict] = {}
        if out_file.is_file():
            try:
                for it in (json.loads(out_file.read_text(encoding="utf-8")).get("items") or []):
                    if it.get("import_uid"):
                        merged[int(it["moment"])] = it
            except Exception:
                merged = {}
        for it in mapping:
            if it.get("import_uid"):
                merged[int(it["moment"])] = it
        out_file.write_text(
            json.dumps({"zip": str(args.zip_path), "clip": clip, "profile_id": profile_id,
                        "items": [merged[k] for k in sorted(merged)]}, ensure_ascii=False, indent=2),
            encoding="utf-8")

        if args.enqueue and mapping:
            uids = [x["import_uid"] for x in mapping if x.get("import_uid")]
            q = c.post("/api/v1/generation/opensplat/cpu-native/queue",
                       data={"import_uids": ",".join(uids), "iters": iters,
                             "res": args.res, "densify_until": 800, "seed": "auto"},
                       headers=h)
            print("queue", q.status_code, q.text[:300])
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
