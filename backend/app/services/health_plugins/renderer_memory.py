# -*- coding: utf-8 -*-
"""插件：渲染进程内存（页面 JS 堆）——在"被浏览器回收"之前先报警

为什么需要（2026-11-12 崩溃链路实测）：
  · 场景编排页整场高斯常驻 1.24GB；Windows 事件日志出现 `RADAR_PRE_LEAK_64`，
    说明 Chrome 的泄漏雷达已经盯上渲染进程；
  · 内存叠加到 73% 后，浏览器按内存压力回收渲染进程 →「喔唷，崩溃啦（RESULT_CODE_KILLED）」。
  页面心跳（page_heartbeat）会带 `heap_mb`，本插件把它变成可巡检的"早期预警"：
  在真的被回收之前，就能在「平台健康」看到"哪个页面已经涨到 1.2GB"。

判据（近 24h、真实用户会话；探针已在 beat 层排除）：
  · 单页最大堆 ≥ 1200MB → medium（随时可能被回收/必须释放）
  · 单页最大堆 ≥ 800MB  → low（留意，别同时开多个 3D 页）

边界：只读 page_sessions（不触发任何清理、不改数据）。
"""
from datetime import datetime, timedelta

from app.services.platform_health import register_check, Ctx
from app.services import page_heartbeat as ph


@register_check("renderer_memory", scope="frontend", order=18, title="渲染进程内存（页面堆）",
                default_severity="medium", module="健康巡检 / 前端",
                route="/admin/settings/platform-health",
                description="按页面心跳上报的 JS 堆，找出「已经涨到接近被浏览器回收」的页面（≥800MB 提示、≥1200MB 告警）。",
                boundary="只读 page_sessions 心跳表；不清理、不刷新页面。")
def check_renderer_memory(ctx: Ctx) -> list:
    if not ph.init():
        return []
    since = (datetime.now() - timedelta(hours=24)).strftime("%Y-%m-%d %H:%M:%S")
    try:
        c = ph._conn(ro=True)
        try:
            rows = [dict(r) for r in c.execute(
                "SELECT route, heap_mb, last_seen, user_id FROM page_sessions"
                " WHERE last_seen>=? AND COALESCE(is_probe,0)=0 AND heap_mb IS NOT NULL"
                # 2026-11-14：探针 UA 兜底排除（CDP 附着时 is_probe 可能漏标）
                " AND COALESCE(ua,'') NOT LIKE '%Playwright%'"
                " AND COALESCE(ua,'') NOT LIKE '%HeadlessChrome%'"
                " ORDER BY heap_mb DESC LIMIT 5", (since,))]
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return []
    if not rows:
        return []
    top = rows[0]
    mb = float(top.get("heap_mb") or 0)
    if mb < 800:
        return []
    detail = (f"近 24h 页面 JS 堆最高 {mb:.0f}MB（{top.get('route')}，用户 {top.get('user_id') or '?'}，"
              f"{top.get('last_seen')}）；其余："
              + "、".join(f"{r['route']} {float(r['heap_mb']):.0f}MB" for r in rows[1:4]))
    if mb >= 1200:
        detail += ("。已接近浏览器回收阈值：请释放该标签（关闭 3D 编辑页/后台 60s 会自动释放画布），"
                   "否则会出现「喔唷，崩溃啦（RESULT_CODE_KILLED）」。")
        sev = "medium"
    else:
        detail += "。留意不要同时开多个 3D 页面。"
        sev = "low"
    return [{"kind": "renderer_heap_high", "severity": sev, "subject": top.get("route") or "page", "detail": detail}]
