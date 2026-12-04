# -*- coding: utf-8 -*-
"""插件：Agent 变更闸门（过期/失败/漂移/源缺失）

判据：
  · audit_status=fail → high（必跑失败/证据过期/范围漂移/复核缺失）
  · audit_status=warn 或 source_missing → medium
  · sync_state=error → medium
  · 每类最多 3 条，避免刷屏；任务执行失败由 ops_jobs 负责，不在这里重复。

边界：只读 change_gate_changes；不执行命令、不改文件、不自动修复。
"""
from app.services.platform_health import register_check, Ctx
from app.services import change_gate


@register_check(
    "change_gate", scope="infra", order=18,
    title="Agent 变更闸门（过期/失败/漂移）",
    default_severity="medium", module="研发纪律 / 变更闸门",
    route="/admin/dev-knowledge?view=gate",
    description="读取变更闸门投影，报告超时未收尾、证据过期、必跑项失败、范围漂移、源缺失与同步失败。",
    boundary="只读 change_gate_changes/change_gate_events；不执行命令、不改文件、不自动修复。",
)
def check_change_gate(ctx: Ctx) -> list:
    try:
        rows = change_gate.health_rows(50)
    except Exception:  # noqa: BLE001
        return []
    if not rows:
        return []

    out = []
    for row in rows:
        if len(out) >= 3:
            break
        change_id = row.get("change_id")
        title = row.get("title") or change_id
        audit = row.get("audit_status") or ""
        if row.get("source_missing"):
            out.append({
                "kind": "change_gate_source_missing", "severity": "medium",
                "subject": change_id,
                "detail": f"变更单 {change_id}「{title}」的本地文件已不存在；后台保留历史投影，需人工确认是否补回或清理。",
            })
            continue
        if row.get("sync_state") == "error":
            out.append({
                "kind": "change_gate_sync_error", "severity": "medium",
                "subject": change_id,
                "detail": f"变更单 {change_id} 同步失败：{(row.get('sync_error') or '')[:160]}",
            })
            continue
        if audit == "fail":
            drift = row.get("drift_files") or []
            detail = f"变更单 {change_id}「{title}」审计未通过（status={row.get('status')}"
            if row.get("evidence_status") == "fail":
                detail += "，证据失败"
            if drift:
                detail += f"，范围外改动：{'、'.join(drift[:3])}"
            detail += "）。到「研发知识 → 变更闸门」查看详情并修复。"
            out.append({
                "kind": "change_gate_failed", "severity": "high",
                "subject": change_id, "detail": detail,
            })
        elif audit == "warn":
            out.append({
                "kind": "change_gate_warn", "severity": "medium",
                "subject": change_id,
                "detail": f"变更单 {change_id}「{title}」存在过期/待处理项（status={row.get('status')}）。到「研发知识 → 变更闸门」查看。",
            })
    return out
