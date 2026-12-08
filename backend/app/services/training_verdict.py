"""One-glance verdict for a training run.

This is the decision layer above raw metrics: delivery / preview / improve /
incomplete / failed, with missing fields and concrete next actions.
"""
from __future__ import annotations

DELIVERY_PSNR = 25.0
DELIVERY_CAMS = 48
DELIVERY_ITERS = 1500


def _gate_checks(gate: dict | None) -> list[dict]:
    if not isinstance(gate, dict):
        return []
    checks = gate.get("checks")
    return checks if isinstance(checks, list) else []


def assess_training_result(
    *,
    status: str,
    cams: int | None,
    iters: int | None,
    psnr: float | None,
    ssim: float | None = None,
    has_ply: bool = True,
    has_meta: bool = True,
    has_duration: bool = True,
    has_seed: bool = True,
    gate: dict | None = None,
) -> dict:
    status = (status or "").lower()
    missing = []
    if not has_ply:
        missing.append("ply")
    if not has_meta:
        missing.append("meta")
    if not has_duration:
        missing.append("duration")
    if not has_seed:
        missing.append("seed")
    if psnr is None:
        missing.append("psnr")
    if ssim is None:
        missing.append("ssim")
    if not cams:
        missing.append("cams")
    if not iters:
        missing.append("iters")

    if status != "completed" and not status.startswith("completed"):
        return {
            "verdict": "failed",
            "label": "失败/未完成",
            "reasons": [f"run status={status or 'unknown'}"],
            "missing": missing,
            "next_actions": ["查看 task/runs 日志与错误；修复后重跑"],
        }
    if missing:
        return {
            "verdict": "incomplete",
            "label": "数据不完整",
            "reasons": ["缺少: " + ", ".join(missing)],
            "missing": missing,
            "next_actions": ["先补齐证据（PLY/meta/指标/耗时/seed）再判定；不要拿残缺记录当交付"],
        }

    gate_checks = _gate_checks(gate)
    gate_blocked = any(c.get("status") == "block" for c in gate_checks)
    if gate_blocked:
        reasons = [c.get("message") for c in gate_checks if c.get("status") == "block"]
        return {
            "verdict": "blocked",
            "label": "门禁阻断",
            "reasons": [r for r in reasons if r],
            "missing": [],
            "next_actions": ["先解决阻断项；阻断记录不可交付"],
        }

    actions: list[str] = []
    codes = {str(c.get("code")) for c in gate_checks}
    if "stability_repeats_missing" in codes:
        actions.append("同条件重复训练 3 次，确认 PSNR/SSIM 波动")
    if "baseline_not_comparable" in codes:
        actions.append("建立同采集/同尺度基线后再谈提升幅度")
    if "holdout_low_resolution" in codes:
        actions.append("用 1080p holdout 复核（当前 960 渲染仅作相对比较）")

    cams = int(cams or 0)
    iters = int(iters or 0)
    if cams < DELIVERY_CAMS:
        return {
            "verdict": "preview",
            "label": "预览档",
            "reasons": [f"机位 {cams}v < {DELIVERY_CAMS}v"],
            "missing": [],
            "next_actions": [f"补录/重训到 {DELIVERY_CAMS}v / {DELIVERY_ITERS} 步后再交付"] + actions,
        }
    if iters < DELIVERY_ITERS:
        return {
            "verdict": "needs_improve",
            "label": "需提升",
            "reasons": [f"训练 {iters} 步 < {DELIVERY_ITERS} 步"],
            "missing": [],
            "next_actions": [f"提升到 {DELIVERY_ITERS} 步以上，再做 3 次稳定性验证"] + actions,
        }
    if float(psnr) < DELIVERY_PSNR:
        return {
            "verdict": "needs_improve",
            "label": "需提升",
            "reasons": [f"PSNR {float(psnr):.2f} < {DELIVERY_PSNR:g} 交付线"],
            "missing": [],
            "next_actions": ["先查掩码/姿态/取景与重复帧，再考虑加步数；加步数不能替代坏输入"] + actions,
        }
    return {
        "verdict": "delivery",
        "label": "可交付",
        "reasons": [f"{cams}v / {iters} 步 / PSNR {float(psnr):.2f}"],
        "missing": [],
        "next_actions": actions or ["保留同版本对照，按版本轴归档"],
    }
