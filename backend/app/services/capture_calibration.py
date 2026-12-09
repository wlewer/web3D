"""从历史训练/采集记录提炼可复用的采集系数（纯函数 + 汇总）。

只做可解释的统计：按视角数、点数分桶取 PSNR/SSIM 中位；距离系数取高分 3D 会话中位。
不把相关性当因果，样本不足时返回 None，前端回退公式默认值。
"""
from __future__ import annotations

import json
from statistics import median
from typing import Iterable, Optional

VIEW_BUCKETS = ((0, 24, "<=24"), (25, 47, "25-47"), (48, 95, "48-95"), (96, 10**9, ">=96"))
POINT_BUCKETS = ((0, 89_999, "<90k"), (90_000, 119_999, "90-120k"), (120_000, 10**12, ">=120k"))


def _bucket_of(value: int, buckets) -> Optional[str]:
    for lo, hi, name in buckets:
        if lo <= value <= hi:
            return name
    return None


def summarize_runs(rows: Iterable[dict], key: str, buckets) -> list[dict]:
    groups: dict[str, list[dict]] = {}
    for r in rows:
        v = r.get(key)
        if not isinstance(v, (int, float)) or v < 0:
            continue
        name = _bucket_of(int(v), buckets)
        if name:
            groups.setdefault(name, []).append(r)
    out = []
    for _lo, _hi, name in buckets:
        vals = groups.get(name) or []
        psnrs = [x["psnr"] for x in vals if isinstance(x.get("psnr"), (int, float))]
        ssims = [x["ssim"] for x in vals if isinstance(x.get("ssim"), (int, float))]
        if not psnrs:
            out.append({"bucket": name, "n": 0, "psnr_median": None, "ssim_median": None})
            continue
        out.append({
            "bucket": name,
            "n": len(psnrs),
            "psnr_median": round(float(median(psnrs)), 2),
            "ssim_median": round(float(median(ssims)), 4) if ssims else None,
        })
    return out


def recommend_min_views(view_rows: list[dict], floor: int = 48) -> int:
    """有 ≥floor 视角且样本≥3、PSNR 中位不低于 ≤24 桶时，推荐 floor；否则回退 24。"""
    small = next((r for r in view_rows if r["bucket"] == "<=24"), None)
    big = next((r for r in view_rows if r["bucket"] == "48-95"), None)
    if big and big["n"] >= 3 and big["psnr_median"] is not None:
        if not small or small["psnr_median"] is None or big["psnr_median"] >= small["psnr_median"]:
            return floor
    return 24


def median_radius_scale(scales: Iterable[float]) -> Optional[float]:
    vals = sorted(float(x) for x in scales if isinstance(x, (int, float)) and 0.3 <= float(x) <= 3)
    if len(vals) < 3:
        return None
    return round(float(median(vals)), 2)


TRIANGLE_BUCKETS = ((0, 19_999, "<20k"), (20_000, 59_999, "20-60k"), (60_000, 199_999, "60-200k"), (200_000, 10**12, ">=200k"))


def triangle_bucket(triangles: float | int | None) -> Optional[str]:
    if not isinstance(triangles, (int, float)) or triangles < 0:
        return None
    return _bucket_of(int(triangles), TRIANGLE_BUCKETS)


def four_d_sample_of(manifest: dict) -> Optional[dict]:
    """4D 采集 manifest → 机位样本；training_grade 支持 dict 或 JSON 字符串。"""
    if not isinstance(manifest, dict) or str(manifest.get("dataset_type")) != "4dgs_multicam":
        return None
    tg = manifest.get("training_grade") or {}
    if isinstance(tg, str):
        try:
            tg = json.loads(tg)
        except Exception:
            tg = {}
    if not isinstance(tg, dict) or str(tg.get("grade") or "") not in ("T1", "T2"):
        return None
    rig = manifest.get("rig") or {}
    return {"cams": rig.get("camera_count"), "tiers": (tg.get("metrics") or {}).get("tierCount"),
            "fps": rig.get("timeline_fps")}


def summarize_complexity(rows: Iterable[dict]) -> list[dict]:
    """rows: {triangles, psnr?, points?} → 四桶 n/psnr 中位/点数中位/充分性。"""
    groups: dict[str, list[dict]] = {}
    for r in rows:
        b = triangle_bucket(r.get("triangles"))
        if b and r.get("psnr") is not None:
            groups.setdefault(b, []).append(r)
    out = []
    for _lo, _hi, b in TRIANGLE_BUCKETS:
        vals = groups.get(b) or []
        ps = [x["psnr"] for x in vals if isinstance(x.get("psnr"), (int, float))]
        gp = [x["points"] for x in vals if isinstance(x.get("points"), (int, float))]
        out.append({
            "bucket": b, "n": len(ps),
            "psnr_median": round(float(median(ps)), 2) if ps else None,
            "points_median": round(float(median(gp)), 0) if gp else None,
            "sufficient": len(ps) >= 3,
        })
    return out


QA_SECTORS = ('N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW')


def summarize_qa_profile(frames: Iterable[dict]) -> dict:
    """历史逐帧 QA：覆盖中位/最小值、触边帧、低覆盖与方位扇区。

    cover_min 由会话按 3D 1.5% / 4D 3% 注入；缺省按 3D 人形阈值。
    """
    rows = []
    for f in frames:
        cover = f.get("cover")
        edge = f.get("edge")
        if not isinstance(cover, (int, float)):
            continue
        az = f.get("azimuth")
        sector = QA_SECTORS[int(((float(az) % 360) + 360) % 360 / 45) % 8] if isinstance(az, (int, float)) else None
        cmin = f.get("cover_min")
        rows.append({"cover": float(cover), "edge": float(edge or 0), "sector": sector,
                     "cover_min": float(cmin) if isinstance(cmin, (int, float)) else 0.015})
    if not rows:
        return {"sessions": 0, "frames": 0, "cover_median": None, "cover_min": None,
                "edge_frames": 0, "weak_frames": 0, "sectors": [], "sufficient": False}
    covers = sorted(x["cover"] for x in rows)
    edge_frames = sum(1 for x in rows if x["edge"] > 0.015)
    weak = [x for x in rows if x["cover"] < x["cover_min"] or x["edge"] > 0.015]
    counts: dict[str, int] = {}
    for x in weak:
        if x["sector"]:
            counts[x["sector"]] = counts.get(x["sector"], 0) + 1
    sectors = sorted(({"sector": k, "count": v} for k, v in counts.items()), key=lambda z: -z["count"])[:3]
    med = covers[len(covers) // 2] if len(covers) % 2 else (covers[len(covers) // 2 - 1] + covers[len(covers) // 2]) / 2
    return {
        "sessions": 0, "frames": len(rows),
        "cover_median": round(med, 4), "cover_min": round(covers[0], 4),
        "edge_frames": edge_frames, "weak_frames": len(weak),
        "sectors": sectors, "sufficient": len(rows) >= 20,
    }
