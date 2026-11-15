# -*- coding: utf-8 -*-
"""插件：前端页面崩溃（心跳中断且无正常离开标记）

为什么需要：Chrome 渲染进程被 OOM/GPU 杀掉时页面直接显示「喔唷，崩溃啦（RESULT_CODE_KILLED）」，
页内 JS 无法上报——前端异常采集（window.onerror/unhandledrejection）完全失明。
本插件读取 `page_sessions` 心跳表：clean_exit=0 且最后心跳 >180s（24h 内）→ 疑似崩溃。

边界：只读心跳表；不修改页面数据；单页最多报 5 条，避免刷屏。
"""
from app.services.platform_health import register_check, Ctx
from app.services import page_heartbeat as ph


@register_check("page_crash", scope="frontend", order=14, title="前端页面崩溃（心跳中断）",
                default_severity="medium", module="健康巡检 / 前端",
                route="/admin/settings/platform-health",
                description="检测页面心跳在 3 分钟内中断且没有正常离开标记（clean_exit=0），用于发现 RESULT_CODE_KILLED/被系统杀掉。",
                boundary="只读 page_sessions 心跳表；不改页面数据。")
def check_page_crash(ctx: Ctx) -> list:
    try:
        # persist=True 的运行才"认领"（clean_exit=2），避免每轮巡检重复报同一行
        rows = ph.suspects(min_age_seconds=180, within_hours=24, limit=10,
                           claim=bool(getattr(ctx, "persist", True)))
    except Exception:  # noqa: BLE001
        return []
    out = []
    for r in rows[:5]:
        ua = (r.get("ua") or "")[:80]
        heap = r.get("heap_mb")
        vis = r.get("visibility") or "?"
        # 取证线索：后台标签 + 堆不大 → 更像"被外部结束"（管家加速/OOM killer）；堆很大 → 页面自己吃爆
        if heap and float(heap) >= 1024:
            clue = f"最后 JS 堆 {float(heap):.0f}MB（偏大，存在 OOM 风险）"
        elif vis == "hidden":
            clue = f"最后处于后台标签、JS 堆 {(f'{float(heap):.0f}MB' if heap else '未知')} → 更像被系统/安全软件回收（非页面崩溃）"
        else:
            clue = f"最后 JS 堆 {(f'{float(heap):.0f}MB' if heap else '未知')} · 可见性 {vis}"
        out.append({
            "kind": "page_crashed", "severity": "medium", "subject": r.get("route") or "unknown",
            "detail": (f"页面 {r.get('route') or '?'} 最后心跳 {r.get('last_seen')}（用户 {r.get('user_id') or '?'}），"
                       f"之后 3 分钟无心跳且**没有正常离开标记** → 疑似渲染进程被结束（RESULT_CODE_KILLED/OOM/GPU）。"
                       f"{clue}。 UA: {ua}"),
        })
    return out
