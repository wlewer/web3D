#!/usr/bin/env python3
"""Build a recording + training parameter ledger from capture ZIPs and run metas."""
from __future__ import annotations

import argparse
import json
import re
import statistics
import sys
import zipfile
from collections import Counter, defaultdict
from datetime import datetime, timezone
from pathlib import Path

MODEL_KEYS = ("modelUrl", "model", "modelKey")


def parse_version(text: str) -> str:
    match = re.search(r"(?:^|[-_])S(\d{2,3})(?=[-_.]|of|$)", text or "")
    return f"S{match.group(1)}" if match else ""


def layer_count(cameras: list[dict]) -> int:
    values = {round(float(c["elevation_deg"])) for c in cameras if c.get("elevation_deg") is not None}
    return len(values)


def _model_name(value: str) -> str:
    name = re.sub(r"\.(glb|gltf|spz|ply|splat)$", "", value or "", flags=re.I).strip()
    if name.lower().startswith("orbit_"):
        return ""
    return {"robotexpressive": "RobotExpressive", "brainstem": "BrainStem"}.get(name.lower(), name)


def _sidecar_sha(path: Path) -> str:
    sidecar = path.with_suffix(".sha256")
    if sidecar.is_file():
        return sidecar.read_text(encoding="utf-8").split()[0]
    return ""


def recording_row(path: Path) -> dict | None:
    try:
        with zipfile.ZipFile(path) as z:
            if "metadata.json" not in z.namelist():
                return None
            meta = json.loads(z.read("metadata.json"))
            quality = json.loads(z.read("quality_report.json")) if "quality_report.json" in z.namelist() else {}
    except Exception:
        return None
    rig = meta.get("rig") or {}
    if not rig.get("camera_count"):
        return None
    motion = meta.get("motion") or {}
    grade = meta.get("training_grade") or {}
    metrics = grade.get("metrics") or {}
    camera = meta.get("camera") or {}
    temporal = quality.get("temporal") or {}
    failed = quality.get("failed") or []
    reasons = Counter(tuple(item.get("reasons") or []) for item in failed)
    return {
        "kind": "recording",
        "id": path.stem,
        "file": str(path),
        "size_mb": round(path.stat().st_size / 1048576, 2),
        "created_at": meta.get("createdAt") or datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat(),
        "model": _model_name(str(meta.get("modelUrl") or "")),
        "clip": motion.get("clip_name") or "",
        "version": parse_version(path.name) or str(meta.get("version") or ""),
        "cams": int(rig.get("camera_count") or 0),
        "layers": layer_count(rig.get("cameras") or []),
        "fps": meta.get("timeline_fps") or rig.get("timeline_fps"),
        "moments": int(rig.get("moment_count") or 0),
        "duration_sec": rig.get("duration_sec"),
        "resolution": f"{meta.get('width')}x{meta.get('height')}" if meta.get("width") else "",
        "radius_m": rig.get("radius_m"),
        "alpha": bool(camera.get("has_alpha_mask") or (meta.get("capture") or {}).get("has_alpha_mask")),
        "motion_source": motion.get("source") or "",
        "grade": grade.get("grade") or "",
        "pass_rate": metrics.get("qualityPassRatePct"),
        "cover_min": quality.get("coverMin"),
        "cover_max": quality.get("coverMax"),
        "failed": len(failed),
        "failed_reasons": {"/".join(k): v for k, v in reasons.items()},
        "temporal": {
            "camsChecked": temporal.get("camsChecked"),
            "camsMoving": temporal.get("camsMoving"),
            "staticScene": temporal.get("staticScene"),
            "maxDiff": temporal.get("maxDiff"),
        },
        "sha256": _sidecar_sha(path),
    }


def _import_meta(root: Path, import_uid: str | None) -> dict:
    if not import_uid:
        return {}
    path = root / "models" / "opensplat" / "_imports" / str(import_uid) / "meta.json"
    if not path.is_file():
        return {}
    try:
        return json.loads(path.read_text(encoding="utf-8")).get("meta") or {}
    except Exception:
        return {}


def training_row(path: Path, root: Path) -> dict:
    data = json.loads(path.read_text(encoding="utf-8"))
    telemetry = data.get("telemetry") or {}
    args = (telemetry.get("env") or {}).get("script_args") or {}
    run_data = telemetry.get("data") or {}
    holdout = data.get("holdout_eval") or {}
    quality = data.get("quality") or {}
    seed = run_data.get("seed") or {}
    import_meta = _import_meta(root, data.get("import_uid"))
    family = data.get("capture_family_key") or import_meta.get("family_key") or ""
    model = _model_name(str(import_meta.get("modelUrl") or ""))
    if not model:
        model = family.split("-")[0] if family else ""
    iters = int(args.get("iters") or data.get("train_iters") or data.get("iters") or 0)
    requested = int(args.get("densify_until") or 0)
    effective = args.get("densify_until_effective")
    if effective is None:
        effective = min(requested, iters) if requested > 0 and iters > 0 else ((iters * 9) // 10 if iters else 0)
    return {
        "kind": "training",
        "id": data.get("uid") or path.stem.replace(".meta", ""),
        "file": str(path),
        "created_at": data.get("created_at") or datetime.fromtimestamp(path.stat().st_mtime, timezone.utc).isoformat(),
        "import_uid": data.get("import_uid"),
        "model": model,
        "clip": import_meta.get("clip") or (data.get("provenance") or {}).get("clip") or "",
        "version": import_meta.get("version") or parse_version(str(import_meta.get("source_zip") or "")),
        "moment": import_meta.get("moment"),
        "source_zip": Path(str(import_meta.get("source_zip") or "")).name,
        "cams": run_data.get("views"),
        "iters": iters,
        "resolution": args.get("res"),
        "densify_requested": requested,
        "densify_effective": effective,
        "seed": seed.get("source") or args.get("seed"),
        "seed_points": seed.get("points"),
        "holdout": args.get("val_image") or holdout.get("holdout_image"),
        "psnr": holdout.get("psnr"),
        "ssim": holdout.get("ssim"),
        "psnr_full": holdout.get("psnr_full"),
        "ssim_full": holdout.get("ssim_full"),
        "vertices": quality.get("vertices"),
        "steps_per_sec": quality.get("steps_per_sec"),
        "capture_session_id": data.get("capture_session_id"),
        "provenance_complete": bool(data.get("provenance_complete")),
        "temporal_sequence": bool(data.get("temporal_sequence")),
    }


def _jsonl(path: Path, rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with open(path, "w", encoding="utf-8", newline="\n") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")


def _md_cell(value) -> str:
    if value is None:
        return ""
    return str(value).replace("|", "/")


def write_markdown(path: Path, recordings: list[dict], trainings: list[dict]) -> None:
    latest = {}
    for row in recordings:
        key = (row["model"], row["clip"])
        if key not in latest or (row["created_at"] or "") >= (latest[key]["created_at"] or ""):
            latest[key] = row
    lines = [
        "# 录制训练参数台账 v1.0",
        "",
        "> 自动生成：`python scripts/param_ledger.py`。每次新录制/新训练后重跑。",
        "> 机器可查：`docs/04-开发文档/参数台账/recordings.jsonl`、`trainings.jsonl`。",
        "> 多工作区：加 `--extra-root <实验 worktree>`，否则 clean/seedmatch/densify 等实验 meta 不会入册。",
        "",
        "## 1. 模型标准速查（最新录制）",
        "",
        "| 模型 | 动作 | 版本 | 机位/层 | fps/时刻 | 半径 | 等级 | 取景 | 覆盖 | 时间维度 | 文件 |",
        "|---|---|---|---|---|---:|---|---:|---:|---|---|",
    ]
    for (model, clip), row in sorted(latest.items()):
        temporal = row["temporal"]
        lines.append(
            f"| {_md_cell(model)} | {_md_cell(clip)} | {_md_cell(row['version'])} | "
            f"{row['cams']}/{row['layers']} | {_md_cell(row['fps'])}/{row['moments']} | "
            f"{_md_cell(row['radius_m'])} | {_md_cell(row['grade'])} | {_md_cell(row['pass_rate'])}% | "
            f"{_md_cell(row['cover_min'])}–{_md_cell(row['cover_max'])} | "
            f"{'moving' if temporal.get('camsMoving') else 'static/unknown'}({temporal.get('camsMoving')}/{temporal.get('camsChecked')}) | "
            f"{Path(row['file']).name} |"
        )
    lines += [
        "",
        "## 2. 录制历史",
        "",
        "| 模型 | 动作 | 版本 | 机位 | fps | 时刻 | 半径 | 等级 | 取景% | 覆盖 | 触边帧 | 文件 |",
        "|---|---|---|---:|---:|---:|---:|---|---:|---|---:|---|",
    ]
    for row in recordings:
        lines.append(
            f"| {_md_cell(row['model'])} | {_md_cell(row['clip'])} | {_md_cell(row['version'])} | "
            f"{row['cams']} | {_md_cell(row['fps'])} | {row['moments']} | {_md_cell(row['radius_m'])} | "
            f"{_md_cell(row['grade'])} | {_md_cell(row['pass_rate'])} | "
            f"{_md_cell(row['cover_min'])}–{_md_cell(row['cover_max'])} | {row['failed']} | "
            f"{Path(row['file']).name} |"
        )
    groups = defaultdict(list)
    for row in trainings:
        if row["psnr"] is None:
            continue
        if not row["model"] and not row["cams"]:
            continue
        key = (str(row["model"] or ""), str(row["clip"] or ""), int(row["cams"] or 0), int(row["iters"] or 0), int(row["densify_effective"] or 0), str(row["seed"] or ""))
        groups[key].append(row)
    lines += [
        "",
        f"## 3. 训练参数分组（共 {len(trainings)} 条，含 PSNR {sum(1 for r in trainings if r['psnr'] is not None)} 条）",
        "",
        "| 模型 | 动作 | 机位 | 迭代 | densify生效 | seed | n | PSNR中位 | PSNR范围 | SSIM中位 |",
        "|---|---|---:|---:|---:|---|---:|---:|---|---:|",
    ]
    for key, rows in sorted(groups.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        psnrs = [float(r["psnr"]) for r in rows]
        ssims = [float(r["ssim"]) for r in rows if r["ssim"] is not None]
        lines.append(
            f"| {_md_cell(key[0])} | {_md_cell(key[1])} | {_md_cell(key[2])} | {key[3]} | {key[4]} | "
            f"{_md_cell(key[5])} | {len(rows)} | {statistics.median(psnrs):.2f} | "
            f"{min(psnrs):.2f}–{max(psnrs):.2f} | {statistics.median(ssims):.3f} |" if ssims else
            f"| {_md_cell(key[0])} | {_md_cell(key[1])} | {_md_cell(key[2])} | {key[3]} | {key[4]} | "
            f"{_md_cell(key[5])} | {len(rows)} | {statistics.median(psnrs):.2f} | "
            f"{min(psnrs):.2f}–{max(psnrs):.2f} | — |"
        )
    lines += [
        "",
        "## 4. 最近训练明细",
        "",
        "| 时间 | 模型 | 动作 | 机位 | 迭代 | densify | seed | PSNR | SSIM | 文件 |",
        "|---|---|---|---:|---:|---:|---|---:|---:|---|",
    ]
    for row in sorted(trainings, key=lambda item: item["created_at"] or "", reverse=True)[:25]:
        lines.append(
            f"| {_md_cell(row['created_at'])} | {_md_cell(row['model'])} | {_md_cell(row['clip'])} | "
            f"{_md_cell(row['cams'])} | {_md_cell(row['iters'])} | {_md_cell(row['densify_effective'])} | "
            f"{_md_cell(row['seed'])} | {_md_cell(row['psnr'])} | {_md_cell(row['ssim'])} | "
            f"{Path(row['file']).name} |"
        )
    lines += [
        "",
        "## 5. 使用规则",
        "",
        "- 同模型/动作先查“标准速查”；不同模型不要直接复制绝对半径，按 `H/(2·tan(vFov/2)·0.80)` 估下界，再按 edge-cut 3–5% 步进。",
        "- 4D 样片禁用 Idle：实测 `camsMoving=0/staticScene=true` 判废。",
        "- 录制后必须 `passRate=100%`、`failed=0`、`camsMoving=24/24`、`staticScene=false`。",
        "- 训练记录保留请求/实际 densify、seed 点数、留出机位和 provenance；缺字段的旧行保留空值，不猜。",
    ]
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("\n".join(lines) + "\n", encoding="utf-8", newline="")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--root", default=".")
    parser.add_argument("--out-dir", default="docs/04-开发文档/参数台账")
    parser.add_argument("--md", default="docs/04-开发文档/录制训练参数台账-v1.0.md")
    parser.add_argument("--extra-root", action="append", default=[], help="extra repo/worktree roots to index training metas")
    args = parser.parse_args()
    root = Path(args.root).resolve()
    zips = sorted(root.glob("tests/out/orbit/4d-*.zip")) + sorted(root.glob("models/opensplat/_captures/**/*.zip"))
    recordings = []
    seen_recordings = set()
    for path in zips:
        row = recording_row(path)
        if not row:
            continue
        key = (row["model"], row["clip"], row["version"], row["created_at"], row["fps"], row["moments"],
               row["radius_m"], row["pass_rate"], row["cover_min"], row["cover_max"], row["failed"])
        if key not in seen_recordings:
            seen_recordings.add(key)
            recordings.append(row)
    recordings.sort(key=lambda row: (row["model"], row["clip"], row["version"], row["created_at"]))
    roots = [root] + [Path(item).resolve() for item in args.extra_root]
    metas: list[tuple[Path, Path]] = []
    seen = set()
    for base in roots:
        for path in sorted(base.glob("models/opensplat/**/*.meta.json")):
            marker = str(path.resolve())
            if marker not in seen:
                seen.add(marker)
                metas.append((path, base))
    trainings = []
    seen_trainings = set()
    for path, base in metas:
        try:
            row = training_row(path, base)
        except Exception as exc:
            print(f"skip {path}: {exc}", file=sys.stderr)
            continue
        key = (row["id"], row["import_uid"], row["moment"])
        if key not in seen_trainings:
            seen_trainings.add(key)
            trainings.append(row)
    trainings.sort(key=lambda row: (row["model"], row["clip"], row["version"], row["created_at"]))
    out_dir = (root / args.out_dir)
    _jsonl(out_dir / "recordings.jsonl", recordings)
    _jsonl(out_dir / "trainings.jsonl", trainings)
    summary = {
        "recordings": len(recordings),
        "trainings": len(trainings),
        "with_psnr": sum(1 for row in trainings if row["psnr"] is not None),
        "models": sorted({row["model"] for row in recordings if row["model"]}),
        "roots": [str(item) for item in roots],
    }
    (out_dir / "summary.json").write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")
    write_markdown(root / args.md, recordings, trainings)
    print(json.dumps(summary, ensure_ascii=False))
    print(f"recordings={out_dir / 'recordings.jsonl'}")
    print(f"trainings={out_dir / 'trainings.jsonl'}")
    print(f"markdown={root / args.md}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
