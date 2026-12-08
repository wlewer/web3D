"""单时刻训练成品质检：完整（PSNR/SSIM）与清晰（点数/浮点）的可执行标准。

阈值来自 Flair 15 时刻实测（2026-12-07）：
- 15/15 中位 PSNR 30.33 / SSIM .9701；低于 27 / .93 的 m3 首训肉眼可见脚部散点；
- m14 76k 点、PSNR 29.2 仍出现腿部浮点；m3 74k 点同样噪点，补到 140k 后消失；
- m14 补到 102k 后 rel 25.59 但肉眼干净；m4 125k/rel24.16 也干净——rel/kNN 与点密度正相关，
  不能当噪点门，只作为参考指标返回。
"""
from __future__ import annotations

from typing import Literal, Optional

MOMENT_QA = {
    "min_psnr": 27.0,
    "min_ssim": 0.93,
    # 绝对 90k 会误杀 24v 正常模型（历史 24v/1000 点数中位仅 66k），
    # 改为与同家族已完成模型比较；无基线时才用极低绝对底线。
    "family_points_ratio": 0.75,
    "absolute_floor": 50_000,
}

Verdict = Literal["pass", "retrain", "fail"]


def assess_moment_quality(
    *,
    psnr: Optional[float],
    ssim: Optional[float],
    gaussians: Optional[int],
    rel_outliers: Optional[float] = None,
    family_median_points: Optional[float] = None,
) -> dict:
    fails: list[str] = []
    retrains: list[str] = []
    if psnr is None or ssim is None:
        fails.append("缺少 holdout 评测")
    else:
        if psnr < MOMENT_QA["min_psnr"]:
            fails.append(f"PSNR {psnr:.2f} < {MOMENT_QA['min_psnr']:.0f}")
        if ssim < MOMENT_QA["min_ssim"]:
            fails.append(f"SSIM {ssim:.4f} < {MOMENT_QA['min_ssim']}")
    if gaussians is None:
        retrains.append("缺少点数记录")
    elif family_median_points and family_median_points > 0:
        floor = family_median_points * MOMENT_QA["family_points_ratio"]
        if gaussians < floor:
            retrains.append(f"点云 {gaussians:,} < 同家族中位 {family_median_points:,.0f} 的 75%")
    elif gaussians < MOMENT_QA["absolute_floor"]:
        retrains.append(f"点云仅 {gaussians:,} < 绝对底线 {MOMENT_QA['absolute_floor']:,}")
    # rel/kNN 与点密度正相关（m14 重训后 rel 25.6 但视觉干净），不参与判定。
    verdict: Verdict = "fail" if fails else ("retrain" if retrains else "pass")
    reasons = fails + retrains
    return {
        "verdict": verdict,
        "reasons": reasons,
        "thresholds": dict(MOMENT_QA),
        "metrics": {
            "psnr": psnr,
            "ssim": ssim,
            "gaussians": gaussians,
            "family_median_points": family_median_points,
            "rel_outliers": rel_outliers,
        },
    }


def should_auto_retry(
    verdict: str,
    iters: int | None,
    densify_until: int | None,
    has_higher_step: bool,
) -> bool:
    """自动重训一次：仅低步数/低 densify 且尚无更高步数成品时触发，避免循环。"""
    return (
        verdict in ("retrain", "fail")
        and not has_higher_step
        and int(iters or 0) < 1500
        and int(densify_until or 0) < 1200
    )
