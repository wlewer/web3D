"""训练内存预估与预算校验（M3，2026-12-08）。

用途：在提交训练前判断「这套 frames/res/densify 组合会不会把 WSL 训练内存顶爆」，
给出可执行建议（减帧 / 降 densify / 降 res），而不是等它跑到一半卡死。

标定依据（本机真实实测，WSL 上限 9948MB）：
  · 113 帧 / res960 / densify800 / 1000 步 → **RSS 9032.6MB**（占上限 90.8%，余量仅 280MB）
  · 24 帧 / **res1440** / densify800 / 1000 步 → **RSS 9488.6MB**（占 95.4%！）
  · 113 帧 / res480 / densify150 / 150 步 → RSS 1488.4MB（小分辨率基础开销明显）

模型（2026-12-08 二次标定）：
  est_mb = max( K × frames × (res/960)^4 × (1 + densify_until/1600), BASE_MB )
  K = 53.3（113帧/960/800 → 9032.6 反解）
  res 取 **4 次方**（不是平方！）：用 24帧/1440 实测 9488.6 反解
      9488.6 / (53.3 × 24 × 1.5) = 4.94 ≈ 1.5^3.94 ⇒ 指数 ≈ 4
  BASE_MB = 1200（进程+图像加载基础开销；低于此值无意义，防止 480p 被严重低估）

⚠ 阈值（实测校准，不要随意调整）：
  · 113 帧/960/800 实测 90.8%，**能跑完但余量 280MB** → "已验证可跑的上界"
  · safety=0.85（8456MB）会误拦这条已验证配置 → 故取 **0.92（9152MB）**
  · 1440p 实测 9488MB(95.4%) 超预算 → 正确拦截（虽然历史上跑成了，但零余量、极易 OOM）
"""
from __future__ import annotations

K_MB_PER_FRAME = 53.3
BASE_MB = 1200.0
RES_EXPONENT = 4.0
DEFAULT_WSL_LIMIT_MB = 9948
DEFAULT_SAFETY = 0.92


def estimate_train_memory_mb(frames: int, res: int = 960, densify_until: int = 800) -> float:
    """预估训练进程 RSS 峰值（MB）。res 权重为 4 次方（实测标定，不是平方）。"""
    f = max(1, int(frames or 0))
    r = int(res or 960)
    d = max(0, int(densify_until or 0))
    scale = (r / 960.0) ** RES_EXPONENT
    est = K_MB_PER_FRAME * f * scale * (1 + d / 1600.0)
    return round(max(est, BASE_MB), 1)


def check_memory_budget(
    frames: int,
    res: int = 960,
    densify_until: int = 800,
    wsl_limit_mb: int = DEFAULT_WSL_LIMIT_MB,
    safety: float = DEFAULT_SAFETY,
) -> dict:
    """返回 {ok, est_mb, budget_mb, ratio, suggestions[]}。ok=False 时调用方应拒绝。"""
    est = estimate_train_memory_mb(frames, res, densify_until)
    budget = round(float(wsl_limit_mb) * float(safety), 1)
    ratio = round(est / float(wsl_limit_mb), 3) if wsl_limit_mb else None
    suggestions: list[str] = []

    if est > budget:
        # 1) 降到能把 est 压进预算的最大帧数
        per_frame = max(1e-6, est / max(1, int(frames or 1)))
        max_frames = int(budget // per_frame)
        if max_frames >= 8 and max_frames < int(frames or 0):
            suggestions.append(f"减帧到 ≤{max_frames}（当前 {frames}）")
        # 2) 降 densify
        base = K_MB_PER_FRAME * max(1, int(frames or 1)) * ((int(res or 960) / 960.0) ** RES_EXPONENT)
        if base > 0:
            max_dens = int(round((budget / base - 1) * 1600))
            if 0 <= max_dens < int(densify_until or 0):
                suggestions.append(f"densify_until 降到 ≤{max_dens}（当前 {densify_until}）")
        # 3) 降 res（960 是当前主力档；480 仅调试用，PSNR 实测仅 13.9）
        if int(res or 960) > 480:
            est480 = estimate_train_memory_mb(frames, 480, densify_until)
            if est480 <= budget:
                suggestions.append(f"res 降到 480（预估 {est480:.0f}MB，但实测 PSNR 仅 13.9，不建议交付）")

    return {
        "ok": est <= budget,
        "est_mb": est,
        "budget_mb": budget,
        "wsl_limit_mb": wsl_limit_mb,
        "ratio": ratio,
        "safety": safety,
        "suggestions": suggestions,
    }


def format_reject_message(result: dict) -> str:
    """生成给用户看的 422 文案。"""
    est = result.get("est_mb")
    budget = result.get("budget_mb")
    limit = result.get("wsl_limit_mb")
    sugg = "；".join(result.get("suggestions") or []) or "请减少帧数或降低分辨率"
    return (
        f"内存预检未通过：预估峰值 {est:.0f}MB 超过可用预算 {budget:.0f}MB"
        f"（WSL 上限 {limit}MB × 安全系数 {result.get('safety')}）。建议：{sugg}。"
        f"（参考实测：113 帧/960p/densify800 峰值 9032MB，已占上限 90.8%）"
    )
