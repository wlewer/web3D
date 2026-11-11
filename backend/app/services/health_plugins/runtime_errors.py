# -*- coding: utf-8 -*-
"""插件：运行时异常（前端 + 后端，近 24 小时，按指纹归并）。

为什么需要：巡检是"周期体检"，原先看不见**运行时**故障——
前端白屏/组件炸/未捕获 Promise（浏览器上报），后端未捕获异常/5xx/无人 await 的任务异常
（服务端兜底采集）。两类现在统一进同一张表，本检查汇成一条问题，交给 AI 用 `error.recent` 取证。

判据（宁可少报不误报）：
  · 只统计 status='open' 的指纹（已解决/已静默不算）；
  · **后端来源（source=backend）任意一条 → medium**（服务端异常不是"低");
  · 仅前端：1~2 类 → low；≥3 类或单指纹爆发（≥50 次）→ medium。

边界：只读 frontend_errors 表做汇总；不改数据、不触发修复、不写历史。
"""
from app.services.platform_health import register_check, Ctx
from app.services import frontend_errors as fe


@register_check("runtime_errors", scope="frontend", order=12, title="运行时异常（前端+后端，近 24h）",
                default_severity="low", module="健康巡检 / 运行时",
                route="/admin/settings/platform-health",
                description="汇总近 24 小时未处理的运行时异常：前端白屏/组件报错/未捕获 Promise/资源失败，"
                            "以及后端未捕获异常、5xx、无人 await 的任务异常。可用 AI 的 error.recent 继续取证。",
                boundary="只读 frontend_errors 表做统计；不修改数据、不触发修复、不写历史。")
def check_runtime_errors(ctx: Ctx) -> list:
    try:
        st = fe.stats(hours=24)
    except Exception:  # noqa: BLE001 —— 表不可用就不下结论（宁可漏报不误报）
        return []
    opens = int(st.get("open") or 0)
    if opens <= 0:
        return []
    events = int(st.get("events") or 0)
    perf_open = int(st.get("open_perf") or 0)
    top = st.get("top") or []
    sources = st.get("sources") or {}
    # 只有"后端崩溃类"才升 medium；慢请求（perf）属性能事件，不跟故障同级
    backend_open = any((t.get("source") == "backend" and t.get("kind") != "perf") for t in top)
    top_txt = "；".join(
        f"[{t.get('source') or 'frontend'}]{t.get('kind')}@{t.get('route') or '-'}×{t.get('count')}"
        f"（{str(t.get('message') or '')[:60]}）"
        for t in top[:3]
    )
    burst = any(int(t.get("count") or 0) >= 50 for t in top)
    severity = "medium" if (backend_open or opens >= 3 or burst) else "low"
    return [{
        "kind": "runtime_error", "severity": severity, "subject": "runtime",
        "detail": f"近 24h 有 {opens} 类未处理运行时异常（累计 {events} 次；"
                  f"来源 前端 {int(sources.get('frontend') or 0)} / 后端 {int(sources.get('backend') or 0)}）"
                  f"{'；存在爆发指纹' if burst else ''}"
                  f"{f'；另有 {perf_open} 类慢请求（perf，单列不计入异常）' if perf_open else ''}。Top：{top_txt}"
                  f" ⇒ 可在 AI 助手问「最近报了什么错」用 error.recent 取证；"
                  f"确认修复后把对应指纹标为 resolved 即可恢复绿。",
    }]
