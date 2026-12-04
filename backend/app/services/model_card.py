"""Derive a model card from the archived run snapshot and gate evidence."""
from __future__ import annotations

from sqlalchemy.ext.asyncio import AsyncSession

from app.models.dev_knowledge import DevModelRun
from app.models.orbit_capture import OrbitCaptureSession


def _fmt(value) -> str:
    return "—" if value is None or value == "" else str(value)


def input_artifact_sha(run: DevModelRun) -> str:
    """Prefer archived run hash; fall back to gate-recovered import hash."""
    gate = run.gate_json if isinstance(run.gate_json, dict) else {}
    return run.artifact_sha256 or ((gate.get("hashes") or {}).get("input_artifact") or "")


async def build_model_card(db: AsyncSession, run: DevModelRun) -> dict:
    snapshot = run.snapshot_json if isinstance(run.snapshot_json, dict) else {}
    data = snapshot.get("data") if isinstance(snapshot.get("data"), dict) else {}
    params = snapshot.get("params") if isinstance(snapshot.get("params"), dict) else {}
    quality = snapshot.get("quality") if isinstance(snapshot.get("quality"), dict) else {}
    holdout = snapshot.get("holdout_eval") if isinstance(snapshot.get("holdout_eval"), dict) else {}
    gate = run.gate_json if isinstance(run.gate_json, dict) else {}
    session = await db.get(OrbitCaptureSession, run.capture_session_id) if run.capture_session_id else None

    card = {
        "schema": "web3d-model-card/v1",
        "name": run.version_label or run.uid,
        "uid": run.uid,
        "family_key": run.family_key,
        "version": run.version_label or run.uid,
        "intended_use": "从录制素材生成可交互的 3D 高斯模型，用于预览、精修和经批准的发布。",
        "not_intended_for": "未经门禁和人工批准的自动生产发布；也不承诺超出已测场景、视角与分辨率范围的质量。",
        "provenance": {
            "capture_session_id": run.capture_session_id,
            "import_uid": run.import_uid,
            "frame_source": data.get("frame_source"),
            "image_count": data.get("image_count"),
            "colmap_registered": data.get("colmap_registered"),
            "colmap_points": data.get("colmap_points"),
            "input_kind": data.get("input_kind"),
            "input_artifact_sha256": input_artifact_sha(run),
            "scale_known": bool(data.get("real_height_meters")),
            "real_height_meters": data.get("real_height_meters"),
            "model_sha256": run.model_sha256,
            "manifest_sha256": (snapshot.get("capture") or {}).get("manifest_sha256")
            or (session.manifest_sha256 if session else None),
            "complete": "full" if run.capture_session_id else "partial",
        },
        "training": {
            key: params.get(key) for key in (
                "source", "matcher", "iters", "train_iters", "final_step",
                "refine_iters", "source_step", "densify_from", "densify_until",
                "mask_count", "max_image_size", "downscale_factor",
                "sh_degree_interval", "ssim_weight", "split_freq",
                "device", "num_threads", "image",
            ) if params.get(key) is not None
        },
        "metrics": {
            "rel_outliers": quality.get("rel_outliers"),
            "d50": quality.get("d50"),
            "p99": quality.get("p99"),
            "gaussians": quality.get("vertices") or run.gaussians,
            "holdout": holdout,
        },
        "gate": {
            "status": run.gate_status,
            "stages": gate.get("stages") or {},
            "raw_overall": gate.get("raw_overall"),
            "override": gate.get("override"),
        },
        "promotion": {
            "stage": run.promotion_stage,
            "is_baseline": bool(run.is_baseline),
            "promoted_by": run.promoted_by,
            "promoted_at": run.promoted_at,
            "model_id": run.model_id,
        },
        "limitations": run.defects or "尚未登记人工缺陷；以门禁证据为准。",
        "memory": run.memory,
        "correction": run.correction,
        "next_step": run.next_step,
        "evidence_uri": run.evidence_uri,
        "capture": {
            "family_key": session.family_key if session else None,
            "grade": session.grade if session else None,
            "grade_source": (session.grade_reason or {}).get("source") if session else None,
        },
    }

    holdout_line = "未运行"
    if (
        holdout.get("status") == "ok"
        and holdout.get("psnr") is not None
        and holdout.get("ssim") is not None
    ):
        region = "主体" if holdout.get("metric_region") == "subject" else "全图"
        holdout_line = (
            f"PSNR {_fmt(holdout.get('psnr'))} / SSIM {_fmt(holdout.get('ssim'))} / "
            f"LPIPS {_fmt(holdout.get('lpips'))}（{region}）"
        )
    elif holdout:
        holdout_line = f"失败/不可用：{_fmt(holdout.get('error') or holdout.get('status') or '指标不完整')}"
    markdown = "\n".join([
        f"# Model Card · {card['name']}",
        "",
        f"- UID: `{run.uid}`",
        f"- 家族: `{run.family_key}`",
        f"- 晋级: {run.promotion_stage}" + ("（基线）" if run.is_baseline else ""),
        f"- 门禁: {run.gate_status}",
        f"- 来源: {card['provenance']['frame_source'] or '—'} / {card['provenance']['image_count'] or '—'} 帧 / 注册 {card['provenance']['colmap_registered'] or '—'}",
        "- 训练参数: " + " · ".join(
            f"{key}={value}" for key, value in card["training"].items()
            if key not in ("image",)
        ),
        f"- 高斯: {card['metrics']['gaussians'] or '—'}；离群: {card['metrics']['rel_outliers'] if card['metrics']['rel_outliers'] is not None else '—'}%",
        f"- Holdout: {holdout_line}",
        f"- 模型 SHA256: `{run.model_sha256 or '—'}`",
        f"- 输入包 SHA256: `{input_artifact_sha(run) or '—'}`",
        f"- 尺度: {data.get('real_height_meters') or '未标定'}；许可需复核"
        f"- 采集 manifest: `{card['provenance']['manifest_sha256'] or '—'}`",
        f"- 门禁原始结果: {gate.get('raw_overall') or '—'}"
        + (f"；override: {gate['override'].get('reason')}" if (gate.get("override") or {}).get("reason") else ""),
        "",
        "## 本轮记忆",
        run.memory or "—",
        "",
        "## 已知限制",
        run.defects or "—",
        "",
        "## 参数修正",
        run.correction or "—",
        "",
        "## 下一轮方向",
        run.next_step or "—",
        "",
        "## 证据",
        run.evidence_uri or "—",
    ])
    return {"json": card, "markdown": markdown}
