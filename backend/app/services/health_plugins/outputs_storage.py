# -*- coding: utf-8 -*-
"""插件：临时产物体积（多目录白名单：outputs/.work/测试数据/VR Lab 缓存/日志…）

为什么需要：临时产物曾累积到 77GB（320 个 Chrome profile）。只靠人记得删不现实，必须进巡检。
判据（阈值可在「临时产物清理」页配置）：
  · 临时总量 ≥ critical_gb（默认 30GB）→ high
  · ≥ warn_gb（默认 10GB）→ medium
  · 可清理量 ≥ 5GB → low
红线：只读扫描，不删除；清理只处理白名单目录，代码/模型/文档永不删除。
"""
from app.services.platform_health import register_check, Ctx
from app.services import temp_cleanup as tc


@register_check("outputs_storage", scope="infra", order=13, title="临时产物体积（多目录）",
                default_severity="medium", module="健康巡检 / 存储",
                route="/admin/settings/outputs",
                description="统计临时产物（outputs/.work/测试数据/VR Lab 缓存/探针日志等）总体积与可清理量；超阈值告警。",
                boundary="只读扫描，不删除；清理仅在「临时产物清理」页手动/按保留期执行，代码与模型目录永不触碰。")
def check_outputs_storage(ctx: Ctx) -> list:
    try:
        data = tc.scan(include_protected=False)
        st = tc.get_settings()
    except Exception:  # noqa: BLE001
        return []
    total_gb = data.get("total_bytes", 0) / 1024 ** 3
    reclaim_gb = data.get("reclaimable_bytes", 0) / 1024 ** 3
    crit_raw, warn_raw, ret_raw = st.get("critical_gb"), st.get("warn_gb"), st.get("retention_days")
    crit = float(30 if crit_raw is None else crit_raw)
    warn = float(10 if warn_raw is None else warn_raw)
    retention = int(7 if ret_raw is None else ret_raw)
    top = sorted([t for t in data.get("targets", []) if t.get("bytes")], key=lambda x: -x["bytes"])[:3]
    top_txt = "、".join(f"{t['label']} {t['bytes'] / 1024 ** 2:.0f}MB" for t in top)
    detail = (f"临时产物共 {total_gb:.1f}GB / {data.get('total_files', 0)} 个文件；"
              f"按保留 {retention} 天可清理 {reclaim_gb:.1f}GB。大头：{top_txt or '—'}。"
              f"阈值：告警 {warn:.0f}GB / 严重 {crit:.0f}GB（模型/代码目录受红线保护，不参与清理）。")
    if total_gb >= crit:
        return [{"kind": "outputs_too_large", "severity": "high", "subject": "temp",
                 "detail": detail + " 请到「临时产物清理」立即处理。"}]
    if total_gb >= warn:
        return [{"kind": "outputs_too_large", "severity": "medium", "subject": "temp",
                 "detail": detail + " 建议按保留期清理。"}]
    if reclaim_gb >= 5:
        return [{"kind": "outputs_reclaimable", "severity": "low", "subject": "temp",
                 "detail": detail + " 可择机清理。"}]
    return []
