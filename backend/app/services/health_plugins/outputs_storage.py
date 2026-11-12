# -*- coding: utf-8 -*-
"""插件：临时产物体积（outputs/ 是否该清理）

为什么需要：outputs/ 是探针/测试产物目录，曾累积到 77GB（320 个 Chrome profile，每个 ~230MB）。
只靠人偶尔想起来删不现实，必须进巡检：超阈值就在平台健康里亮，并可跳转清理页。

判据（阈值可在清理页配置）：
  · ≥ critical_gb（默认 30GB）→ high
  · ≥ warn_gb（默认 10GB）→ medium
  · 可清理量 ≥ 5GB（虽未超总阈值）→ low
边界：只读扫描（60s 缓存），不在这里删除任何文件。
"""
from app.services.platform_health import register_check, Ctx
from app.services import outputs_cleanup as oc


@register_check("outputs_storage", scope="infra", order=13, title="临时产物体积（outputs/）",
                default_severity="medium", module="健康巡检 / 存储",
                route="/admin/settings/outputs",
                description="统计 outputs/ 总体积、文件数、可清理量与按龄分布；超阈值提示清理/调整保留期。",
                boundary="只读扫描，不删除任何文件；删除只能在「临时产物清理」页手动/按保留期执行。")
def check_outputs_storage(ctx: Ctx) -> list:
    try:
        s = oc.scan()
        st = oc.get_settings()
    except Exception:  # noqa: BLE001
        return []
    if not s.get("exists"):
        return []
    total_gb = s.get("total_bytes", 0) / 1024 ** 3
    reclaim_gb = s.get("reclaimable_bytes", 0) / 1024 ** 3
    crit_raw, warn_raw, ret_raw = st.get("critical_gb"), st.get("warn_gb"), st.get("retention_days")
    crit = float(30 if crit_raw is None else crit_raw)
    warn = float(10 if warn_raw is None else warn_raw)
    retention = int(7 if ret_raw is None else ret_raw)
    detail = (f"outputs/ 共 {total_gb:.1f}GB / {s.get('total_files', 0)} 个文件；"
              f"按保留 {retention} 天可清理 {reclaim_gb:.1f}GB；最旧 {s.get('oldest') or '—'}。"
              f"阈值：告警 {warn:.0f}GB / 严重 {crit:.0f}GB。")
    out = []
    if total_gb >= crit:
        out.append({"kind": "outputs_too_large", "severity": "high", "subject": "outputs",
                    "detail": detail + " 请在「临时产物清理」页面立即清理。"})
    elif total_gb >= warn:
        out.append({"kind": "outputs_too_large", "severity": "medium", "subject": "outputs",
                    "detail": detail + " 建议按保留期清理。"})
    elif reclaim_gb >= 5:
        out.append({"kind": "outputs_reclaimable", "severity": "low", "subject": "outputs",
                    "detail": detail + " 可择机清理。"})
    return out
