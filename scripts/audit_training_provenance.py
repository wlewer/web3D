#!/usr/bin/env python3
"""Audit recording -> training provenance and parameter cohorts.

Usage:
  python scripts/audit_training_provenance.py
  python scripts/audit_training_provenance.py --meta-dir models/opensplat --db data/closedloop/2026-12-04/web3d_closedloop.db
"""
from __future__ import annotations

import argparse
import glob
import hashlib
import json
import os
import sqlite3
import statistics
from collections import Counter, defaultdict
from pathlib import Path

try:
    from provenance_contract import duration_matches_moments
    from training_schedule import effective_densify_until
except ImportError:
    from scripts.provenance_contract import duration_matches_moments
    from scripts.training_schedule import effective_densify_until

REQUIRED_META = (
    "capture_session_id", "import_uid", "image_count", "views", "mask_count",
    "seed", "iters", "densify_until", "resolution", "holdout_psnr",
    "holdout_ssim", "render_resolution", "gt_resolution",
)
REQUIRED_SESSION = ("cams", "fps", "duration_sec", "moments", "resolution", "has_alpha_mask", "segment_index")


def _meta_record(path: Path) -> dict:
    d = json.loads(path.read_text(encoding="utf-8"))
    telem = d.get("telemetry") or {}
    data = telem.get("data") or {}
    env = telem.get("env") or {}
    args = env.get("script_args") or {}
    hold = d.get("holdout_eval") or {}
    seed = data.get("seed") if isinstance(data.get("seed"), dict) else {}
    prov = d.get("provenance") or {}
    iters = args.get("iters") or d.get("train_iters") or d.get("iters")
    dens_req = args.get("densify_until")
    if dens_req is None:
        dens_req = d.get("densify_until")
    if d.get("densify_until_effective") is not None:
        dens_eff = d.get("densify_until_effective")
    elif dens_req is not None:
        dens_eff = effective_densify_until(dens_req, iters)
    else:
        dens_eff = None
    return {
        "uid": d.get("uid") or path.name.replace(".meta.json", ""),
        "prov": prov,
        "provenance_complete": bool(d.get("provenance_complete")),
        "temporal_sequence": bool(d.get("temporal_sequence")),
        "capture_session_id": d.get("capture_session_id"),
        "import_uid": d.get("import_uid"),
        "image_count": d.get("image_count"),
        "views": data.get("views") or getattr(seed, "get", lambda _k: None)("cameras_used"),
        "mask_count": data.get("mask_count"),
        "seed": seed.get("source") or args.get("seed"),
        "seed_points": seed.get("points"),
        "iters": iters,
        "densify_until": dens_eff,
        "densify_until_requested": dens_req,
        "resolution": data.get("resolution"),
        "holdout_psnr": hold.get("psnr"),
        "holdout_ssim": hold.get("ssim"),
        "holdout_image": hold.get("holdout_image"),
        "holdout_pose_sha256": d.get("holdout_pose_sha256"),
        "source_zip_meta": d.get("source_zip"),
        "render_resolution": [hold.get("render_width"), hold.get("render_height")],
        "gt_resolution": [hold.get("gt_width"), hold.get("gt_height")],
        "render_scale": (hold.get("render_width") or 0) / (hold.get("gt_width") or 1),
        "rel_outliers": (d.get("quality") or {}).get("rel_outliers"),
        "raw": d,
    }


def _sessions(db_path: str) -> dict:
    if not db_path or not os.path.isfile(db_path):
        return {}
    db = sqlite3.connect(db_path)
    out = {}
    for import_uid, manifest, family_key in db.execute(
        "select import_uid, manifest_json, family_key from orbit_capture_sessions"
    ):
        try:
            m = json.loads(manifest or "{}")
        except Exception:
            m = {}
        out[import_uid] = {"manifest": m, "family_key": family_key}
    return out


def within_family_cells(metas: list[dict], metric: str = "holdout_psnr") -> list[tuple]:
    """同一家族、固定 seed/densify/res 下，按机位×迭代分组，分离混杂因素。"""
    grouped = defaultdict(lambda: defaultdict(list))
    for m in metas:
        fam = m.get("family")
        if not fam or m.get(metric) is None:
            continue
        if m.get("views") in (None, "") or m.get("iters") in (None, ""):
            continue
        if m.get("seed") in (None, "") or m.get("densify_until") in (None, ""):
            continue
        combo = (str(m["seed"]), str(m["densify_until"]), str(m.get("resolution")))
        holdout_key = m.get("holdout_pose_sha256") or m.get("holdout_image") or ""
        grouped[(fam, m.get("source_zip") or "", holdout_key)][combo].append(m)
    out = []
    for key, combos in grouped.items():
        combo, runs = max(combos.items(), key=lambda kv: len(kv[1]))
        if len(runs) < 2:
            continue
        cells = defaultdict(list)
        for m in runs:
            cells[(int(m["views"]), int(m["iters"]))].append(float(m[metric]))
        out.append((key, combo, cells))
    return sorted(out)


def _cell_delta(cells, a, b):
    if a not in cells or b not in cells:
        return None
    na, nb = len(cells[a]), len(cells[b])
    delta = statistics.median(cells[b]) - statistics.median(cells[a])
    return delta, na, nb


def import_source(meta_dir: str, import_uid: str | None, holdout_image: str | None) -> tuple[str, object, str | None]:
    base = Path(meta_dir) / "_imports" / str(import_uid or "")
    path = base / "meta.json"
    if not path.is_file():
        return "", None, None
    try:
        meta = (json.loads(path.read_text(encoding="utf-8")).get("meta") or {})
    except Exception:
        return "", None, None
    pose_sha = None
    poses_path = base / "poses.json"
    if holdout_image and poses_path.is_file():
        try:
            images = json.loads(poses_path.read_text(encoding="utf-8")).get("images") or []
            hit = next((x for x in images if x.get("name") == holdout_image), None)
            if hit:
                pose = {k: hit.get(k) for k in ("position", "target", "up")}
                pose_sha = hashlib.sha256(
                    json.dumps(pose, sort_keys=True, separators=(",", ":")).encode("utf-8")
                ).hexdigest()
        except Exception:
            pose_sha = None
    return meta.get("source_zip") or "", meta.get("segment_index"), pose_sha


def family_section(metas: list[dict], metric: str, title: str, digits: int) -> None:
    pairs = [
        ("48v-24v @1500", (24, 1500), (48, 1500)),
        ("48v-24v @1000", (24, 1000), (48, 1000)),
        ("1500-1000 @24v", (24, 1000), (24, 1500)),
        ("1500-1000 @48v", (48, 1000), (48, 1500)),
        ("2000-1500 @48v", (48, 1500), (48, 2000)),
        ("48v/1500-24v/1000 (combined default)", (24, 1000), (48, 1500)),
    ]
    combined = []
    print(f"\n[within-family fixed-condition {title}]")
    for group, combo, cells in within_family_cells(metas, metric):
        if len(cells) < 2:
            continue
        holdout = (group[2] or "?")
        holdout = holdout[:12] if len(holdout) > 20 else holdout
        label = f"{group[0]} | {os.path.basename(group[1]) or '(no source)'} | holdout={holdout}"
        parts = [f"{v}v/{i} n={len(x)} med={statistics.median(x):.{digits}f}"
                 for (v, i), x in sorted(cells.items())]
        print(f"  {label} [{combo[0]}/densify{combo[1]}/{combo[2]}]: " + "; ".join(parts))
        for name, a, b in pairs:
            d = _cell_delta(cells, a, b)
            if not d:
                continue
            delta, na, nb = d
            low = " low-n" if min(na, nb) < 2 else ""
            print(f"    {name}: {delta:+.{digits}f} (n={na},{nb}){low}")
            if name.startswith("48v/1500-24v/1000"):
                combined.append(delta)
        for it in sorted({i for _, i in cells}):
            views = sorted({v for v, i in cells if i == it})
            for x, y in zip(views, views[1:]):
                if (x, y) == (24, 48):
                    continue
                d = _cell_delta(cells, (x, it), (y, it))
                if not d:
                    continue
                delta, na, nb = d
                low = " low-n" if min(na, nb) < 2 else ""
                print(f"    {y}v-{x}v @{it} (same source): {delta:+.{digits}f} (n={na},{nb}){low}")
    if combined:
        print(f"  combined default 24v/1000 -> 48v/1500 {title}: n={len(combined)} "
              f"med={statistics.median(combined):+.{digits}f} "
              f"range={min(combined):+.{digits}f}..{max(combined):+.{digits}f}")


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--meta-dir", default="models/opensplat")
    ap.add_argument("--db", default="data/closedloop/2026-12-04/web3d_closedloop.db")
    ap.add_argument("--json", default="")
    args = ap.parse_args()

    metas = [_meta_record(Path(p)) for p in glob.glob(os.path.join(args.meta_dir, "*.meta.json"))]
    for m in metas:
        m["source_zip"], m["segment"], derived_sha = import_source(
            args.meta_dir, m.get("import_uid"), m.get("holdout_image")
        )
        m["source_zip"] = m.get("source_zip_meta") or m["source_zip"]
        m["holdout_pose_sha256"] = m.get("holdout_pose_sha256") or derived_sha
    sessions = _sessions(args.db)
    for m in metas:
        s = sessions.get(m["import_uid"] or "") or {}
        sm = s.get("manifest") or {}
        prov = m.get("prov") or {}
        family = s.get("family_key") or (m["raw"].get("capture_family_key")) or prov.get("clip")
        m["family"] = family
        m["session"] = {
            "cams": sm.get("cams") or sm.get("trainCams") or prov.get("cams"),
            "fps": sm.get("fps") or prov.get("fps"),
            "duration_sec": sm.get("duration_sec") or sm.get("duration") or prov.get("duration_sec"),
            "moments": sm.get("moments") or prov.get("moments"),
            "resolution": sm.get("resolution") or prov.get("resolution"),
            "has_alpha_mask": sm.get("has_alpha_mask") if sm.get("has_alpha_mask") is not None else prov.get("has_alpha_mask"),
            "segment_index": sm.get("segment_index") or prov.get("segment_index"),
            "clip": sm.get("clip") or prov.get("clip"),
            "moment": sm.get("moment") or prov.get("moment"),
        }

    def group(keyfn, label):
        g = defaultdict(list)
        for m in metas:
            if m["holdout_psnr"] is None:
                continue
            g[str(keyfn(m))].append(float(m["holdout_psnr"]))
        print(f"\n[{label}]")
        for k, v in sorted(g.items()):
            if len(v) >= 2:
                print(f"  {k}: n={len(v)} med={statistics.median(v):.2f} min={min(v):.2f} max={max(v):.2f}")

    print(f"meta files: {len(metas)}; with PSNR: {sum(1 for m in metas if m['holdout_psnr'] is not None)}")
    print(f"sessions in DB: {len(sessions)}")
    print("\n[missing training-meta fields]")
    for key in REQUIRED_META:
        miss = sum(1 for m in metas if m.get(key) in (None, "", [], [None, None]))
        print(f"  {key}: missing {miss}/{len(metas)}")
    print("\n[missing capture-session fields (joined by import_uid)]")
    for key in REQUIRED_SESSION:
        miss = sum(1 for m in metas if (m["session"] or {}).get(key) in (None, ""))
        print(f"  {key}: missing {miss}/{len(metas)}")

    group(lambda m: m["views"], "views")
    group(lambda m: m["iters"], "iters")
    group(lambda m: m["seed"], "seed")
    group(lambda m: m["densify_until"], "densify_until")

    family_section(metas, "holdout_psnr", "PSNR", 2)
    family_section(metas, "holdout_ssim", "SSIM", 3)

    mismatch = [m for m in metas if m["render_scale"] and abs(m["render_scale"] - 1.0) > 0.01]
    mask_bad = [m for m in metas if m["mask_count"] is not None and m["views"] and m["mask_count"] != m["views"]]
    low = [m for m in metas if m["holdout_psnr"] is not None and float(m["holdout_psnr"]) < 25]
    duration_checked = [
        m for m in metas
        if (m["session"] or {}).get("fps") and (m["session"] or {}).get("moments")
        and (m["session"] or {}).get("duration_sec")
    ]
    duration_bad = [
        m for m in duration_checked
        if not duration_matches_moments(
            m["session"]["fps"], m["session"]["moments"], m["session"]["duration_sec"]
        )
    ]
    temporal_bad = [
        m for m in metas
        if m["temporal_sequence"] and int((m["session"] or {}).get("moments") or 0) <= 1
    ]
    print("\n[flags]")
    print(f"  holdout render/GT resolution mismatch: {len(mismatch)}/{len(metas)}")
    print(f"  capture duration != moments/fps: {len(duration_bad)}/{len(duration_checked)} joined sessions")
    print(f"  temporal_sequence on single/unknown moment: {len(temporal_bad)}/{len(metas)}")
    print(f"  mask_count != views: {len(mask_bad)}/{len(metas)}")
    print(f"  PSNR < 25: {len(low)}/{len(metas)}")
    print(f"  provenance_complete: {sum(1 for m in metas if m['provenance_complete'])}/{len(metas)}")
    print(f"  temporal_sequence: {sum(1 for m in metas if m['temporal_sequence'])}/{len(metas)}")
    print("  true 4D canonical/time fields: 0 (current runs are static 3DGS slices)")

    result = {
        "meta_files": len(metas),
        "sessions": len(sessions),
        "missing_meta": {k: sum(1 for m in metas if m.get(k) in (None, "", [], [None, None])) for k in REQUIRED_META},
        "missing_session": {k: sum(1 for m in metas if (m["session"] or {}).get(k) in (None, "")) for k in REQUIRED_SESSION},
        "holdout_resolution_mismatch": len(mismatch),
        "duration_moments_mismatch": len(duration_bad),
        "duration_checked": len(duration_checked),
        "temporal_on_single_moment": len(temporal_bad),
        "mask_mismatch": len(mask_bad),
        "low_psnr": len(low),
        "provenance_complete": sum(1 for m in metas if m["provenance_complete"]),
        "temporal_sequence": sum(1 for m in metas if m["temporal_sequence"]),
        "true_4d_fields": 0,
    }
    if args.json:
        Path(args.json).write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        print(f"\njson written: {args.json}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
