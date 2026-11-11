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
import os
import time

from loguru import logger

_last_fail_at = 0.0


def _note_failure(where: str, e: BaseException) -> None:
    """调度器失败必须留痕：日志 + （10 分钟内最多一次）进总控台。

    原先三处 `except: pass` 会让"自动巡检连续失败"完全静默——
    虽然有 auto_stale 检查兜底，但那是 30 分钟粒度，且不说明原因。
    """
    global _last_fail_at
    try:
        logger.warning(f"[health] 自动巡检异常（{where}）：{type(e).__name__}: {e}")
    except Exception:  # noqa: BLE001
        pass
    now = time.time()
    if now - _last_fail_at >= 600:
        _last_fail_at = now
        try:
            from app.services import frontend_errors as _fe
            _fe.capture_backend("task", f"health scheduler {where}: {type(e).__name__}: {e}", route="scheduler")
        except Exception:  # noqa: BLE001
            pass
from datetime import datetime
from pathlib import Path

from app.services import platform_health as ph
from app.services import health_store as hs

_task: "asyncio.Task | None" = None
_lock = asyncio.Lock()
TICK_SEC = 60

# ★ 2026-11-05（#81 开 auto_fix 前必堵的洞）：**跨进程互斥**
#   原实现只有进程内 asyncio.Lock。而 app 配置 WORKERS=4，实测本机同时存在 2 个
#   uvicorn 进程 ⇒ 开启自动巡检后每个进程各跑一份（轮询/写库重复）；一旦 auto_fix=1，
#   还会**并发执行修复**（并发拉起服务/同时改任务状态），正是"越修越糟"。
#   这里用 lock 文件（pid|ts）做单领导：拿不到就跳过本轮，600s 未续期视为陈旧可抢占。
_TICK_LOCK = Path(__file__).resolve().parents[3] / "logs" / "health.tick.lock"
TICK_LOCK_STALE_SEC = 600


def _acquire_tick_lock() -> bool:
    """跨进程单领导：本轮巡检只有第一个抢到锁的进程会执行。"""
    try:
        _TICK_LOCK.parent.mkdir(parents=True, exist_ok=True)
        for _ in range(2):
            try:
                fd = os.open(str(_TICK_LOCK), os.O_CREAT | os.O_EXCL | os.O_WRONLY)
                os.write(fd, f"{os.getpid()}|{time.time()}".encode("utf-8"))
                os.close(fd)
                return True
            except FileExistsError:
                try:
                    raw = _TICK_LOCK.read_text(encoding="utf-8", errors="ignore").split("|")
                    ts = float(raw[1]) if len(raw) > 1 else 0.0
                except Exception:  # noqa: BLE001
                    ts = 0.0
                if time.time() - ts < TICK_LOCK_STALE_SEC:
                    return False
                try:
                    _TICK_LOCK.unlink()
                except OSError:
                    return False
        return False
    except Exception:  # noqa: BLE001 —— 锁故障不得拖垮调度器
        return False


def _release_tick_lock() -> None:
    try:
        _TICK_LOCK.unlink()
    except OSError:
        pass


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
    # ★ 跨进程单领导：多 worker/多实例下只让一个进程跑本轮（详情见 _acquire_tick_lock 注释）
    if not _acquire_tick_lock():
        return
    try:
        async with _lock:
            await ph.run_checks(deep=bool(st.get("deep")), fix=bool(st.get("auto_fix")),
                                scope=scope, kinds=(kinds or None), trigger="auto")
    finally:
        _release_tick_lock()


async def _loop() -> None:
    # ★ 启动预热（2026-11-10 性能优化）：重启后首次点开巡检页原本要 8.6s（冷缓存 + PowerShell + 首轮
    #   静态扫描）。启动后 3s 跑一次 **不落库** 的只读巡检，把 TTL 缓存与 OS 文件缓存预热，
    #   用户首次打开降到 ~0.5s。persist=False ⇒ 不写历史/台账，不产生噪声。
    await asyncio.sleep(3)
    try:
        # 用 get_preview() 预热：同时填充 _CHECK_CACHE 与 _PREVIEW，
        # 这样用户首次打开页面也能立即拿到结果（而不是同步跑一遍扫描）。
        await ph.get_preview(trigger="auto")
    except Exception as e:  # noqa: BLE001 —— 预热失败不影响服务，但要留痕
        _note_failure("preheat", e)

    while True:
        try:
            await run_tick_once()
        except Exception as e:  # noqa: BLE001 —— 调度器自身绝不拖垮服务，但必须留痕
            _note_failure("tick", e)
        await asyncio.sleep(TICK_SEC)


def start() -> None:
    global _task
    if _task is None or _task.done():
        _task = asyncio.create_task(_loop())


async def stop() -> None:
    """停止调度器并等待任务退出。

    ★ 2026-11-05（日志实证）：原实现 `except Exception` 抓不住 `asyncio.CancelledError`
    （3.8+ 起它继承 BaseException，不是 Exception）⇒ 关停时 uvicorn 报
    "Application shutdown failed"，且 main.shutdown_event 里排在后面的 redis 断开会被跳过。
    这里显式吞掉取消信号（取消本来就表示"按预期停掉"）。
    """
    global _task
    if _task is not None:
        _task.cancel()
        try:
            await _task
        except asyncio.CancelledError:
            pass
        except Exception:  # noqa: BLE001
            pass
        _task = None


def is_running() -> bool:
    return _task is not None and not _task.done()
