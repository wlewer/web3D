# -*- coding: utf-8 -*-
"""健康巡检自动调度器（"手自一体"的自动那一半）。

行为：
  · 每 60s 检查一次配置；仅当 health_settings.enabled=True 且距上次自动巡检
    ≥ interval_min 分钟时才触发一次（避免重启后立刻重复跑、避免过密）。
  · 触发时按配置执行 run_checks(trigger="auto", fix=auto_fix, kinds=启用项)：
      - auto_fix=False → 只读巡检（只报告，绝不改任何东西）；
      - auto_fix=True  → 对 fixable 项执行安全自修（服务类在"有建造进程"时仍自动跳过，
                         这是服务层硬护栏，调度器无法绕过）。
  · 与手动巡检互斥（asyncio.Lock），且 run_checks 内部已保证不抛异常。

边界（安全设计，非功能缺失）：
  · 默认 enabled=False —— 不开开关时行为与今天完全一致（不自动跑、不自动改）。
  · 禁用项（disabled_checks）不会被自动巡检执行；手动巡检仍可全量跑。
  · 自动修复只可能发生在平台巡检已定义的"三类安全自修"范围内，绝无其它副作用。
"""
import asyncio
from datetime import datetime

from app.services import platform_health as ph
from app.services import health_store as hs

_task: "asyncio.Task | None" = None
_lock = asyncio.Lock()
TICK_SEC = 60


def _elapsed_ok(interval_min: int) -> bool:
    last = hs.last_auto_ts()
    if not last:
        return True
    try:
        # platform_health.ts 用本地 time.strftime → 这里同样用本地时间比较
        dt = datetime.strptime(last, "%Y-%m-%d %H:%M:%S")
        return (datetime.now() - dt).total_seconds() >= max(1, interval_min) * 60
    except Exception:  # noqa: BLE001
        return True


async def run_tick_once() -> None:
    """执行一次调度判断（供 loop 与测试调用）。"""
    st = hs.get_settings()
    if not st.get("enabled"):
        return
    if not _elapsed_ok(int(st.get("interval_min") or 30)):
        return
    disabled = set(st.get("disabled_checks") or [])
    kinds = [c["name"] for c in ph.registered() if c["name"] not in disabled]
    scope = (st.get("scope") or "").strip() or None   # ''=全局；否则只巡检该域（局部针对）
    async with _lock:
        await ph.run_checks(deep=bool(st.get("deep")), fix=bool(st.get("auto_fix")),
                            scope=scope, kinds=(kinds or None), trigger="auto")


async def _loop() -> None:
    # 启动后先等一个 tick 再判断，避免与 startup 其它初始化争抢
    while True:
        try:
            await run_tick_once()
        except Exception:  # noqa: BLE001 —— 调度器自身绝不拖垮服务
            pass
        await asyncio.sleep(TICK_SEC)


def start() -> None:
    global _task
    if _task is None or _task.done():
        _task = asyncio.create_task(_loop())


async def stop() -> None:
    global _task
    if _task is not None:
        _task.cancel()
        try:
            await _task
        except Exception:  # noqa: BLE001
            pass
        _task = None


def is_running() -> bool:
    return _task is not None and not _task.done()
