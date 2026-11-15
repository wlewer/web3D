# -*- coding: utf-8 -*-
"""插件：运维/定时任务执行质量（任务中心 ↔ 平台健康 的监督闭环）

为什么需要：任务中心能"跑"，但没人盯"跑没跑成"。没有这条巡检，定时任务连续失败只会安静躺在
`ops_task_runs` 里；打包失败也只在页面上闪一下。这里把两类事实变成巡检问题：

判据：
  · 24h 内有 failed 执行 → medium（附最近一条错误信息 + 任务名）
  · 启用中的 cron 任务 next_run 已过期 > 10 分钟（调度器没在跑/被停）→ high
  · 7 天内有失败的打包作业 → low（客户包构建失败不会立刻影响线上，但交付会卡住）

边界：只读 ops_* 三张表；不触发任何任务、不删任何记录。
"""
from datetime import datetime, timedelta

from app.services.platform_health import register_check, Ctx
from app.services import ops_center as ops


@register_check("ops_jobs", scope="infra", order=17, title="运维任务执行质量（任务/打包）",
                default_severity="medium", module="健康巡检 / 运维",
                route="/admin/ops",
                description="统计 24h 定时任务失败数、调度器是否卡住（next_run 过期）、7 天内打包作业失败，把「跑没跑成」变成可巡检事实。",
                boundary="只读 ops_tasks/ops_task_runs/ops_jobs；不执行任务、不改数据。")
def check_ops_jobs(ctx: Ctx) -> list:
    try:
        tasks = ops.list_tasks()
        runs = ops.list_runs(limit=200)
        jobs = ops.list_jobs(limit=50)
    except Exception:  # noqa: BLE001
        return []

    out = []
    now = datetime.now()

    # ① 调度器卡住：启用中的 cron 任务 next_run 过期超过 10 分钟
    overdue = []
    for t in tasks:
        if not t.get("enabled") or not t.get("cron") or not t.get("next_run_at"):
            continue
        try:
            nxt = datetime.strptime(t["next_run_at"], "%Y-%m-%d %H:%M:%S")
        except Exception:  # noqa: BLE001
            continue
        if (now - nxt) > timedelta(minutes=10):
            overdue.append(f"{t['name']}({t['code']}) 应于 {t['next_run_at']}")
    if overdue:
        out.append({
            "kind": "ops_scheduler_stalled", "severity": "high", "subject": "ops-scheduler",
            "detail": ("定时任务已过期未执行（调度器可能未启动/被停）：" + "；".join(overdue[:3]) +
                       "。检查后端启动日志里的 [ops] 调度器启动，或在本页「启动」调度。"),
        })

    # ② 24h 失败
    cut = (now - timedelta(hours=24)).strftime("%Y-%m-%d %H:%M:%S")
    failed = [r for r in runs if (r.get("status") == "failed" and (r.get("started_at") or "") >= cut)]
    if failed:
        f = failed[0]
        out.append({
            "kind": "ops_task_failed", "severity": "medium", "subject": f.get("name") or f.get("code"),
            "detail": (f"24 小时内定时任务失败 {len(failed)} 次（最近：{f.get('name')} @ {f.get('started_at')}，"
                       f"错误：{(f.get('error') or '')[:160]}）。到「任务管理」看执行记录并修复处理器。"),
        })

    # ③ 7 天打包失败（交付相关，低优先级）
    cut7 = (now - timedelta(days=7)).strftime("%Y-%m-%d %H:%M:%S")
    bad_jobs = [j for j in jobs if j.get("status") == "failed" and (j.get("created_at") or "") >= cut7]
    if bad_jobs:
        j = bad_jobs[0]
        out.append({
            "kind": "ops_pack_failed", "severity": "low", "subject": j.get("kind"),
            "detail": (f"7 天内有 {len(bad_jobs)} 次打包作业失败（最近 {j.get('created_at')}：{j.get('message')}）。"
                       f"到「运维管理 → 打包」看日志尾巴。"),
        })
    return out
