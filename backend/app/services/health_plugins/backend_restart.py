# -*- coding: utf-8 -*-
"""插件：后端进程自证（是否刚启动 / 上次是否非正常退出）。

为什么需要：实测验收中途后端进程消失（无优雅退出日志），所有监测一起失明；
端口检查只能看到"没监听"，被新进程顶替后又变绿 —— 看不出"它刚重启过"。

判据：
  · uptime < 10 分钟 → low（"刚启动"，提醒可能是被守护进程/系统重启，而不是你手动重启）；
  · 上次没有优雅关闭标记 → medium（**非正常退出**），且只上报一次（claim 后置位）。

边界：只读写 `runtime_meta` 自证表（含"已上报"标记），不触碰任何业务数据。
"""
from app.services.platform_health import register_check, Ctx
from app.services import runtime_meta as rt


@register_check("backend_restart", scope="infra", order=11, title="后端进程自证（重启/非正常退出）",
                default_severity="medium", module="健康巡检 / 运行时",
                route="/admin/settings/platform-health",
                description="记录后端启动次数/时间与是否优雅关闭；用于发现崩溃/被守护进程重启，"
                            "避免'进程没了但页面还是绿的'。",
                boundary="只读写 runtime_meta 自证表（含已上报标记），不改业务数据。")
def check_backend_restart(ctx: Ctx) -> list:
    out = []
    try:
        info = rt.info()
    except Exception:  # noqa: BLE001
        return []
    up = int(info.get("uptime_s") or 0)
    if info.get("started_at") and up < 600:
        out.append({
            "kind": "backend_started_recently", "severity": "low", "subject": "backend",
            "detail": f"后端进程刚启动 {up}s（启动 #{info.get('boot_count')}）；若你不是手动重启，"
                      f"请检查是否被系统/容器/守护脚本重启。",
        })
    # 预览/预热（persist=False）只展示、不消费：否则事件会被没人看的运行"吃掉"
    try:
        unc = rt.claim_unclean_report(claim=bool(getattr(ctx, "persist", True)))
    except Exception:  # noqa: BLE001
        unc = None
    if unc:
        out.append({
            "kind": "backend_unclean_exit", "severity": "medium", "subject": "backend",
            "detail": f"上次进程**非正常退出**（没有优雅关闭标记，发生于 {unc.get('at')}）；"
                      f"当前启动 #{unc.get('boot_count')}。请对照该时段的 5xx/任务异常排查崩溃原因。",
        })
    return out


# 日志体积（本轮实测 _uvicorn_agent.log 20 分钟涨到 8.5MB）：超过阈值就提醒轮转
_LOG_SOFT_MB = 50


@register_check("log_rotation", scope="infra", order=12, title="运行日志体积（是否需要轮转）",
                default_severity="low", module="健康巡检 / 运行时",
                route="/admin/settings/platform-health",
                description="检查 backend/*.log 体积；超过阈值提示轮转，避免磁盘被日志吃满。",
                boundary="只读文件大小；不删除、不裁剪任何日志。")
def check_log_rotation(ctx: Ctx) -> list:
    from pathlib import Path
    root = Path(__file__).resolve().parents[3]
    out = []
    try:
        for p in sorted(root.glob("*.log")):
            try:
                mb = p.stat().st_size / 1024 / 1024
            except Exception:  # noqa: BLE001
                continue
            if mb >= _LOG_SOFT_MB:
                out.append({
                    "kind": "log_too_large", "severity": "low", "subject": p.name,
                    "detail": f"{p.name} 已 {mb:.1f}MB（阈值 {_LOG_SOFT_MB}MB）；建议轮转/归档，"
                              f"避免磁盘与检索变慢。",
                })
    except Exception:  # noqa: BLE001
        return []
    return out
