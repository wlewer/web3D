"""Objective gate calculation for archived OpenSplat model versions."""
from __future__ import annotations

import hashlib
import json
import math
import os
from pathlib import Path
import re
from typing import Any

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.config import settings
from app.models.dev_knowledge import DevModelRun
from app.models.orbit_capture import OrbitCaptureSession

GATE_SCHEMA = "web3d-quality-gate/v1"
_STATUS_ORDER = {"not_evaluated": 0, "pass": 1, "warn": 2, "block": 3}


def _mode() -> str:
    mode = os.getenv("QUALITY_GATE_MODE", "warn").strip().lower()
    return mode if mode in ("warn", "enforce") else "warn"


def _worst(statuses: list[str]) -> str:
    scored = [s for s in statuses if s in _STATUS_ORDER]
    return max(scored, key=lambda s: _STATUS_ORDER[s]) if scored else "not_evaluated"


def _snapshot(run: DevModelRun) -> dict:
    value = run.snapshot_json
    return value if isinstance(value, dict) else {}


def _section(run: DevModelRun, key: str) -> dict:
    value = _snapshot(run).get(key)
    return value if isinstance(value, dict) else {}


def _quality(run: DevModelRun) -> dict:
    return _section(run, "quality")


def _capture(run: DevModelRun) -> dict:
    return _section(run, "capture")


def _data(run: DevModelRun) -> dict:
    return _section(run, "data")


def _params(run: DevModelRun) -> dict:
    return _section(run, "params")


def _num(value: Any) -> float | None:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        return None
    number = float(value)
    return number if math.isfinite(number) else None


def _env_float(name: str, default: float) -> float:
    try:
        value = float(os.getenv(name, str(default)))
        return value if math.isfinite(value) else default
    except (TypeError, ValueError):
        return default


def _sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as fh:
        for chunk in iter(lambda: fh.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _read_ply_vertices(path: Path) -> int | None:
    try:
        with path.open("rb") as fh:
            head = fh.read(8192).decode("ascii", errors="ignore")
        match = re.search(r"element\s+vertex\s+(\d+)", head)
        return int(match.group(1)) if match else None
    except OSError:
        return None


def _read_meta(path: Path) -> tuple[dict, str]:
    try:
        value = json.loads(path.read_text(encoding="utf-8", errors="replace"))
        return (value, "") if isinstance(value, dict) else ({}, "meta 不是对象")
    except Exception as exc:
        return {}, f"{type(exc).__name__}: {exc}"


def _same_scale(left: DevModelRun, right: DevModelRun) -> bool | None:
    """Compare explicit scale-affecting parameters; unknown stays unknown."""
    keys = ("downscale_factor", "max_image_size")
    known = False
    for key in keys:
        a, b = _params(left).get(key), _params(right).get(key)
        if a is not None and b is not None:
            known = True
            try:
                if float(a) != float(b):
                    return False
            except (TypeError, ValueError):
                return False
    return True if known else None


async def _baseline(db: AsyncSession, run: DevModelRun) -> DevModelRun | None:
    rows = (await db.execute(
        select(DevModelRun).where(
            DevModelRun.family_key == run.family_key,
            DevModelRun.uid != run.uid,
        ).order_by(DevModelRun.created_at.asc(), DevModelRun.recorded_at.asc())
    )).scalars().all()
    explicit = next((row for row in rows if row.is_baseline), None)
    if explicit is not None:
        return explicit
    return next((row for row in rows if _quality(row).get("rel_outliers") is not None), None)


def _import_package_hashes(models_dir: Path, import_uid: str) -> tuple[str, str]:
    """Recompute manifest/artifact hashes from the stored import package.

    Legacy/CLI runs have no capture-session row, so run.artifact_sha256 stays
    empty and G1 cannot verify the input. The files are still on disk; hashing
    them restores verifiable lineage without inventing a passport.
    """
    dest = models_dir / "_imports" / import_uid
    meta_path = dest / "meta.json"
    if not meta_path.is_file():
        return "", ""
    try:
        meta = json.loads(meta_path.read_text(encoding="utf-8"))
        images_dir = dest / "images"
        frames = sorted(
            ({"name": p.name} for p in images_dir.iterdir() if p.is_file()),
            key=lambda item: item["name"],
        ) if images_dir.is_dir() else []
        if not frames:
            return "", ""
        from app.services.capture_session import hash_import_package

        artifact_sha, manifest_sha, _ = hash_import_package(dest, {
            "source": meta.get("source"),
            "meta": meta.get("meta") or {},
            "has_poses": bool(meta.get("has_poses")),
            "frames": frames,
        })
        return artifact_sha, manifest_sha
    except Exception:
        return "", ""


async def evaluate_model_uid_external(uid: str) -> dict | None:
    """Evaluate a freshly archived run outside a request-scoped session.

    The archive write and this call are separate sessions; under load the row can
    be briefly invisible (observed 2026-11-30: auto-gate skipped, row stayed
    not_evaluated). Retry briefly instead of silently returning None.
    """
    import asyncio
    from app.database import async_session_maker
    for attempt in range(6):
        async with async_session_maker() as db:
            run = (await db.execute(
                select(DevModelRun).where(DevModelRun.uid == uid)
            )).scalar_one_or_none()
            if run is not None:
                return await evaluate_model_run(db, run)
        await asyncio.sleep(0.5)
    logger.warning(f"[gate] 评估时找不到 run {uid}（重试后仍缺失）")
    return None


async def evaluate_model_run(
    db: AsyncSession,
    run: DevModelRun,
    models_dir: Path | None = None,
) -> dict:
    models_dir = Path(models_dir or settings.OPENSLAT_DIR)
    capture = _capture(run)
    quality = _quality(run)
    checks: list[dict] = []
    stage_status: dict[str, str] = {}

    # G0: capture passport presence/grade. The grade may still be a client claim.
    session = await db.get(OrbitCaptureSession, run.capture_session_id) if run.capture_session_id else None
    computed_artifact = computed_manifest = ""
    if run.import_uid and (not run.artifact_sha256 or session is None):
        computed_artifact, computed_manifest = _import_package_hashes(models_dir, run.import_uid)
    if session is None:
        if run.capture_session_id:
            g0 = "block"
            checks.append({
                "code": "capture_dangling",
                "status": "block",
                "message": "模型引用的录制会话不存在",
            })
        else:
            g0 = "warn"
            checks.append({"code": "capture_missing", "status": "warn", "message": "模型没有录制会话血缘"})
    elif str(session.grade or capture.get("grade") or "").lower() == "reject":
        g0 = "block"
        checks.append({"code": "capture_rejected", "status": "block", "message": "录制素材等级为 reject"})
    else:
        grade_reason = session.grade_reason if isinstance(session.grade_reason, dict) else {}
        g0 = "warn" if grade_reason.get("source") == "client_claim" else "pass"
        checks.append({"code": "capture_grade_claim", "status": g0, "message": "素材等级仍需服务端复核"})
    stage_status["G0_capture"] = g0

    # G1: import linkage consistency.
    data = _data(run)
    import_uid = run.import_uid or capture.get("import_uid") or (session.import_uid if session else "")
    g1 = "pass"
    if not import_uid:
        g1 = "warn"
        checks.append({"code": "import_missing", "status": "warn", "message": "模型没有导入包关联"})
    else:
        if session is not None and session.import_uid != import_uid:
            g1 = "block"
            checks.append({"code": "import_mismatch", "status": "block", "message": "会话与导入包不一致"})
        if (
            session is not None
            and run.artifact_sha256
            and session.artifact_sha256
            and session.artifact_sha256 != run.artifact_sha256
        ):
            g1 = "block"
            checks.append({
                "code": "import_artifact_mismatch",
                "status": "block",
                "message": "模型的输入包哈希与会话不一致",
            })
        manifest_sha = capture.get("manifest_sha256") or (session.manifest_sha256 if session else "")
        manifest_sha = manifest_sha or computed_manifest
        if not manifest_sha:
            g1 = _worst([g1, "warn"])
            checks.append({
                "code": "import_manifest_missing",
                "status": "warn",
                "message": "模型快照缺少导入 manifest 哈希",
            })
        input_kind = data.get("input_kind") or capture.get("input_kind")
        if input_kind and input_kind != "known_poses":
            g1 = "block"
            checks.append({
                "code": "input_kind_mismatch",
                "status": "block",
                "message": f"导入训练的输入类型为 {input_kind}",
            })
        image_count = int(data.get("image_count") or 0)
        if input_kind == "known_poses" and 0 < image_count < 36:
            g1 = _worst([g1, "warn"])
            checks.append({
                "code": "preview_rig",
                "status": "warn",
                "message": f"机位 {image_count} < 36，属预览级骨架；商用建议 48/96 机位",
            })
        if session is not None and input_kind == "known_poses":
            session_manifest = session.manifest_json if isinstance(session.manifest_json, dict) else {}
            has_poses = bool(session_manifest.get("has_poses"))
            if not has_poses:
                g1 = "block"
                checks.append({
                    "code": "poses_missing",
                    "status": "block",
                    "message": "会话声明已知位姿但缺少 poses",
                })
        session_frames = int(session.frame_count or 0) if session else 0
        image_count = int(data.get("image_count") or 0)
        if input_kind == "known_poses" and session_frames and image_count and session_frames != image_count:
            g1 = _worst([g1, "warn"])
            checks.append({
                "code": "poses_frame_mismatch",
                "status": "warn",
                "message": f"训练帧数 {image_count} 与录制护照 {session_frames} 不一致",
            })
    stage_status["G1_import"] = g1

    # G2: finalized artifact and meta. meta.json is the measurement source of
    # truth; snapshot values are only a compatibility fallback for old runs.
    ply = models_dir / f"{run.uid}.ply"
    meta_path = models_dir / f"{run.uid}.meta.json"
    params = _params(run)
    meta: dict = {}
    final_step = params.get("final_step") or params.get("train_iters")
    final_step_num = 0
    g2 = "pass"
    if not ply.is_file() or not meta_path.is_file():
        g2 = "block"
        checks.append({"code": "artifact_missing", "status": "block", "message": "PLY 或 meta.json 缺失"})
    else:
        meta, meta_error = _read_meta(meta_path)
        if meta_error:
            g2 = "block"
            checks.append({"code": "meta_invalid", "status": "block", "message": meta_error})
        if "final_step" in meta:
            final_step = meta.get("final_step")
        size = ply.stat().st_size
        if size <= 0:
            g2 = "block"
            checks.append({"code": "artifact_empty", "status": "block", "message": "PLY 文件为空"})
        vertices = _read_ply_vertices(ply)
        if vertices is None or vertices <= 0:
            g2 = "block"
            checks.append({"code": "ply_header_invalid", "status": "block", "message": "PLY 缺少有效顶点数"})
        else:
            current_hash = _sha256_file(ply)
            if run.model_sha256 and run.model_sha256 != current_hash:
                g2 = "block"
                checks.append({
                    "code": "artifact_mutated",
                    "status": "block",
                    "message": "PLY 哈希在归档后发生变化",
                })
            run.model_sha256 = current_hash
            meta_vertices = _num((meta.get("quality") or {}).get("vertices"))
            if meta_vertices is not None and meta_vertices > 0:
                drift = abs(vertices - meta_vertices) / meta_vertices
                if drift > 0.01:
                    g2 = _worst([g2, "warn"])
                    checks.append({
                        "code": "gaussian_count_mismatch",
                        "status": "warn",
                        "message": f"PLY 顶点 {vertices} 与 meta {int(meta_vertices)} 不一致",
                    })
        try:
            final_step_num = int(final_step)
        except (TypeError, ValueError):
            final_step_num = 0
        if final_step_num <= 0:
            g2 = "block"
            checks.append({"code": "final_step_missing", "status": "block", "message": "最终步数无效"})
        if run.status not in ("completed", "unknown"):
            g2 = _worst([g2, "warn"])
            checks.append({"code": "run_status", "status": "warn", "message": f"任务状态为 {run.status}"})
        known_poses_input = data.get("input_kind") == "known_poses" or bool(import_uid)
        if known_poses_input:
            meta_source = str(meta.get("source") or "")
            if meta_source and meta_source != "known_poses":
                g2 = "block"
                checks.append({
                    "code": "known_poses_fallback",
                    "status": "block",
                    "message": f"声明已知位姿但实际来源为 {meta_source}",
                })
            elif not meta_source:
                g2 = _worst([g2, "warn"])
                checks.append({
                    "code": "known_poses_source_missing",
                    "status": "warn",
                    "message": "meta 未记录已知位姿来源",
                })
        else:
            registered = _num(data.get("colmap_registered"))
            image_count = _num(data.get("image_count"))
            points = _num(data.get("colmap_points"))
            if registered is None or points is None:
                g2 = _worst([g2, "warn"])
                checks.append({
                    "code": "colmap_metrics_missing",
                    "status": "warn",
                    "message": "COLMAP 路径缺少注册帧数或稀疏点",
                })
            elif image_count and image_count > 0:
                ratio = registered / image_count
                if ratio < 0.8:
                    g2 = "block"
                    checks.append({
                        "code": "colmap_registration_low",
                        "status": "block",
                        "ratio": round(ratio, 4),
                    })
                elif ratio < 0.9:
                    g2 = _worst([g2, "warn"])
                    checks.append({
                        "code": "colmap_registration_warn",
                        "status": "warn",
                        "ratio": round(ratio, 4),
                    })
            if registered and registered > 0 and points is not None:
                per_frame = points / registered
                if per_frame < 100:
                    g2 = "block"
                    checks.append({
                        "code": "colmap_sparse_points_low",
                        "status": "block",
                        "points_per_registered_frame": round(per_frame, 1),
                        "message": f"稀疏点 {int(points)} / 注册帧 {int(registered)} = {per_frame:.1f}/帧 <100，几何会崩坏",
                    })
    stage_status["G2_training"] = g2

    # G3: family baseline comparison.
    baseline = await _baseline(db, run)
    repeat_n = None
    if run.config_hash and (run.import_uid or run.artifact_sha256):
        cond = [DevModelRun.config_hash == run.config_hash, DevModelRun.status == "completed"]
        if run.import_uid:
            cond.append(DevModelRun.import_uid == run.import_uid)
        else:
            cond.append(DevModelRun.artifact_sha256 == run.artifact_sha256)
        repeat_n = len((await db.execute(select(DevModelRun.uid).where(*cond))).scalars().all())
    outlier = _num(quality.get("rel_outliers"))
    holdout_value = _snapshot(run).get("holdout_eval")
    holdout = holdout_value if isinstance(holdout_value, dict) else {}
    holdout_psnr = _num(holdout.get("psnr"))
    holdout_ssim = _num(holdout.get("ssim"))
    if holdout:
        if holdout.get("status") == "ok" and holdout_psnr is not None and holdout_ssim is not None:
            checks.append({
                "code": "holdout_eval",
                "status": "pass",
                "psnr": holdout_psnr,
                "ssim": holdout_ssim,
                "lpips": holdout.get("lpips"),
                "holdout_image": holdout.get("holdout_image"),
            })
        else:
            holdout_status = "warn"
            checks.append({
                "code": "holdout_eval_failed",
                "status": holdout_status,
                "message": str(holdout.get("error") or "holdout 指标不完整"),
            })
    holdout_low_res = False
    if holdout.get("status") == "ok":
        _rw, _gw = _num(holdout.get("render_width")), _num(holdout.get("gt_width"))
        if _rw is None:
            holdout_low_res = True
            checks.append({
                "code": "holdout_resolution_unknown",
                "status": "warn",
                "message": "留出未记录渲染分辨率，不能作为高清证据",
            })
        elif _gw and _rw < _gw * 0.75:
            holdout_low_res = True
            checks.append({
                "code": "holdout_low_resolution",
                "status": "warn",
                "message": f"留出渲染 {int(_rw)}px < GT {int(_gw)}px×0.75，不能作为高清证据",
            })
    holdout_abs_block = False
    if holdout.get("status") == "ok" and holdout_psnr is not None and holdout_ssim is not None:
        region = holdout.get("metric_region")
        is_subject = region == "subject" or (
            region is None and _num(holdout.get("mask_coverage")) is not None
        )
        if is_subject:
            min_psnr = _env_float("QUALITY_GATE_MIN_PSNR", 22.0)
            min_ssim = _env_float("QUALITY_GATE_MIN_SSIM", 0.85)
            if holdout_psnr < min_psnr:
                holdout_abs_block = True
                checks.append({
                    "code": "holdout_psnr_below_target", "status": "block",
                    "psnr": holdout_psnr, "target": min_psnr,
                })
            if holdout_ssim < min_ssim:
                holdout_abs_block = True
                checks.append({
                    "code": "holdout_ssim_below_target", "status": "block",
                    "ssim": holdout_ssim, "target": min_ssim,
                })
        else:
            checks.append({
                "code": "holdout_metric_region_not_subject",
                "status": "warn",
                "message": "留出指标不是主体口径，商用判定需主体 PSNR/SSIM",
            })
    if baseline is None:
        g3 = "block" if holdout_abs_block else "warn"
        checks.append({"code": "baseline_missing", "status": "warn", "message": "家族尚无基线，只能进入候选"})
        baseline_metrics = {}
    else:
        g3 = "block" if holdout_abs_block else "pass"
        if holdout and holdout.get("status") != "ok":
            g3 = _worst([g3, "warn"])
        if holdout and holdout.get("status") == "ok" and (holdout_psnr is None or holdout_ssim is None):
            g3 = _worst([g3, "warn"])
        base_outlier = _num(_quality(baseline).get("rel_outliers"))
        threshold_block = _env_float("QUALITY_GATE_BLOCK_OUTLIER_PP", 2.0)
        threshold_warn = _env_float("QUALITY_GATE_WARN_OUTLIER_PP", 0.5)
        capture_comparable = (
            run.capture_session_id == baseline.capture_session_id
            or not (run.capture_session_id or baseline.capture_session_id)
        )
        scale_comparable = _same_scale(run, baseline)
        if not capture_comparable or scale_comparable is False:
            g3 = _worst([g3, "warn"])
            checks.append({
                "code": "baseline_not_comparable",
                "status": "warn",
                "message": "基线与当前版本不是同采集/同尺度，仅保留参考",
            })
        elif outlier is None or base_outlier is None:
            g3 = _worst([g3, "warn"])
            checks.append({"code": "quality_missing", "status": "warn", "message": "缺少离群占比指标"})
        else:
            delta = round(outlier - base_outlier, 4)
            if delta > threshold_block:
                g3 = "block"
                checks.append({"code": "outlier_regression", "status": "block", "delta": delta})
            elif delta > threshold_warn:
                g3 = _worst([g3, "warn"])
                checks.append({"code": "outlier_regression", "status": "warn", "delta": delta})
        if run.capture_session_id and run.capture_session_id == baseline.capture_session_id and scale_comparable is not False:
            d50 = _num(quality.get("d50"))
            base_d50 = _num(_quality(baseline).get("d50"))
            if d50 is not None and base_d50:
                ratio = round(d50 / max(base_d50, 1e-9), 4)
                if ratio > 1.2:
                    checks.append({"code": "d50_same_capture_regression", "status": "warn", "ratio": ratio})
                    g3 = _worst([g3, "warn"])
        baseline_metrics = {
            "uid": baseline.uid,
            "rel_outliers": _quality(baseline).get("rel_outliers"),
            "d50": _quality(baseline).get("d50"),
        }
        base_holdout = _section(baseline, "holdout_eval")
        base_psnr = _num(base_holdout.get("psnr"))
        if (
            holdout_psnr is not None
            and base_psnr is not None
            and holdout.get("holdout_image") == base_holdout.get("holdout_image")
            and holdout.get("metric_version") == base_holdout.get("metric_version")
        ):
            delta_db = round(holdout_psnr - base_psnr, 4)
            block_db = abs(_env_float("QUALITY_GATE_HOLDOUT_BLOCK_DB", 2.0))
            warn_db = abs(_env_float("QUALITY_GATE_HOLDOUT_WARN_DB", 0.5))
            if delta_db < -block_db:
                g3 = "block"
                checks.append({"code": "holdout_regression", "status": "block", "delta_db": delta_db})
            elif delta_db < -warn_db:
                g3 = _worst([g3, "warn"])
                checks.append({"code": "holdout_regression", "status": "warn", "delta_db": delta_db})
    if holdout_low_res:
        g3 = _worst([g3, "warn"])
    if repeat_n is not None and repeat_n < 3:
        g3 = _worst([g3, "warn"])
        checks.append({
            "code": "stability_repeats_missing",
            "status": "warn",
            "n": repeat_n,
            "required": 3,
            "message": f"同配置同输入仅 {repeat_n} 次，未达到 n≥3 稳定性验收",
        })
    stage_status["G3_quality"] = g3

    # G4: training telemetry completeness — throughput, densify growth, resources.
    telemetry = (run.snapshot_json or {}).get("telemetry") or {}
    timing = telemetry.get("timing") or {}
    dens = telemetry.get("densify") or {}
    g4 = "pass"
    if not telemetry:
        g4 = "warn"
        checks.append({"code": "telemetry_missing", "status": "warn",
                       "message": "缺少训练遥测（步速/加密/资源），无法定位慢、卡与模糊原因"})
    else:
        sps = timing.get("steps_per_sec_avg")
        if isinstance(sps, (int, float)) and sps < 0.5:
            g4 = _worst([g4, "warn"])
            checks.append({"code": "training_slow", "status": "warn",
                           "message": f"平均 {sps} 步/秒（<0.5），检查视角数/加密窗口/宿主负载"})
        dmax = dens.get("max_total")
        if isinstance(dmax, int) and dmax > 400000:
            g4 = _worst([g4, "warn"])
            checks.append({"code": "densify_explosion", "status": "warn",
                           "message": f"加密峰值 {dmax} 高斯（>40 万），低视角合成素材易过拟合出浮点"})
        framing = ((telemetry.get("data") or {}).get("framing") or {})
        hmin = framing.get("height_fill_min")
        if isinstance(hmin, (int, float)) and hmin < 0.5:
            g4 = _worst([g4, "warn"])
            checks.append({"code": "framing_height_fill_low", "status": "warn",
                           "message": f"主体高度填充仅 {hmin:.0%}（<50%），构图偏小；面积指标仅作参考"})
    stage_status["G4_telemetry"] = g4

    raw_overall = _worst(list(stage_status.values()))
    mode = _mode()
    enforced = mode == "enforce"
    if mode == "warn" and raw_overall == "block":
        overall = "warn"
    else:
        overall = raw_overall
    result = {
        "schema": GATE_SCHEMA,
        "mode": mode,
        "enforced": enforced,
        "raw_overall": raw_overall,
        "overall": overall,
        "baseline": baseline_metrics,
        "hashes": {
            "config": run.config_hash,
            "input_artifact": run.artifact_sha256 or computed_artifact,
            "model": run.model_sha256,
        },
        "metrics": {
            "rel_outliers": outlier,
            "d50": quality.get("d50"),
            "p99": quality.get("p99"),
            "gaussians": quality.get("vertices") or run.gaussians,
            "final_step": final_step_num or final_step,
            "psnr": holdout.get("psnr"),
            "ssim": holdout.get("ssim"),
            "lpips": holdout.get("lpips"),
        },
        "stages": stage_status,
        "checks": checks,
        "blocking_codes": [c["code"] for c in checks if c.get("status") == "block"],
    }
    previous = run.gate_json if isinstance(run.gate_json, dict) else {}
    for key in ("override", "baseline_marked_by"):
        if key in previous:
            result[key] = previous[key]
    run.gate_status = overall
    run.gate_json = result
    await db.commit()
    return result
