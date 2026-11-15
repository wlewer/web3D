# -*- coding: utf-8 -*-
"""插件：残留进程（父进程已死）

2026-11-13 用户反馈：转换/生成失败或后端重启后，偶尔还有 splat-transform / 探针浏览器
在后台跑。这里按"父进程已死"这一硬判据识别孤儿，并提供安全清理：

  · 只认：splat-transform CLI、仓库脚本子进程（node/python）、带 --headless 的探针 Chrome；
  · 只清：父进程 PID 已不存在且存活 ≥60s；
  · 绝不：处理父进程仍存活的子进程（正在建造的 LOD、正在跑的定时任务都在后端进程内，
    不受影响）、普通 Chrome/Edge（无 --headless）。
"""
from app.services.platform_health import register_check, Ctx
from app.services import proc_guard as pg


@register_check("stale_processes", scope="infra", order=17, fixable=True, fixer="kill_orphans", cache_ttl=60,
                title="残留进程（父进程已死）", default_severity="medium",
                module="运维 / 进程治理", route="/admin/settings/platform-health",
                entry="PlatformHealthPage",
                description="找出父进程已退出的 splat-transform / 仓库脚本 / 探针 headless Chrome；"
                            "这些进程不会自退，会持续占内存与 GPU。修复=按进程树清理。",
                boundary="只清理「父进程已死且 ≥60s」的自家进程；父进程存活的一律不动；"
                         "普通浏览器（无 --headless）绝不处理；定时任务在后端进程内，不受影响。")
def check_stale_processes(ctx: Ctx) -> list:
    try:
        items = pg.scan_orphans()
    except Exception as e:  # noqa: BLE001 —— 扫不到要如实报，不能假绿
        return [{"kind": "cannot_verify", "severity": "low", "subject": "stale_processes",
                 "detail": f"进程扫描失败（{type(e).__name__}: {e}）"}]
    if not items:
        return []
    out = []
    for it in items[:10]:
        out.append({"kind": "orphan_process", "severity": "medium", "subject": f"{it['name']} pid={it['pid']}",
                    "detail": f"残留约 {it['mb']}MB（{it['age_min']} 分钟）：{it['reason']}"})
    if len(items) > 10:
        out.append({"kind": "orphan_process", "severity": "medium", "subject": "(更多)",
                    "detail": f"另有 {len(items) - 10} 个残留进程"})
    if ctx.fix:
        ok, failed = pg.kill_orphans(items)
        note = f"已清理 {ok}/{len(items)} 个残留进程"
        if failed:
            note += f"，{len(failed)} 个失败（可能无权限）"
        for i in out:
            i["action"] = note
            i["fix_verified"] = ok == len(items)
    else:
        for i in out:
            i["action"] = "将按进程树清理（只动父进程已死的）"
    return out
