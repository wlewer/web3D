"""
看板实时推送中枢（DashboardWSHub）
====================================
进程内 pub/sub + 最新帧缓存（S1-3）。

职责
----
- 订阅管理：`subscribe` / `unsubscribe`（按 datasource_id 分组）。
- 帧广播：`publish` 把帧写入「最新帧缓存」并投递给所有订阅者队列。
- 拉取兜底：`get_latest` 供 `/api/v1/dashboard/frames` 在 ws 类型下取最近一帧。

设计取舍
--------
- **进程内**：单实例部署足够；将来多实例水平扩展时替换为 Redis Pub/Sub，调用方契约不变。
- **慢消费者**：队列满时丢最旧保最新（保实时性、防内存膨胀），不做无限缓冲。
"""
from __future__ import annotations

import asyncio
import time
from typing import Optional

# 单订阅者队列上限（超出即丢最旧）
MAX_QUEUE_SIZE = 32

# 最新帧缓存治理（防长跑内存单调增长）：
#  - 单条帧超过 TTL 未更新 → 视为过期（拉取兜底时返回 None → 上层回退演示数据）
#  - 缓存条目数超过上限 → 按最久未更新淘汰（LRU）
LATEST_TTL_SECONDS = 300
MAX_LATEST_ENTRIES = 200


class DashboardWSHub:
    """看板实时帧中枢（进程内单例）。"""

    def __init__(self) -> None:
        self._latest: dict[str, dict] = {}
        self._subs: dict[str, set[asyncio.Queue]] = {}

    # ---------- 订阅管理 ----------

    def subscribe(self, datasource_id: str, queue: asyncio.Queue) -> None:
        self._subs.setdefault(datasource_id, set()).add(queue)

    def unsubscribe(self, datasource_id: str, queue: asyncio.Queue) -> None:
        queues = self._subs.get(datasource_id)
        if not queues:
            return
        queues.discard(queue)
        if not queues:
            self._subs.pop(datasource_id, None)

    # ---------- 帧广播 ----------

    def publish(self, datasource_id: str, frame: dict) -> int:
        """写入最新帧缓存并广播，返回成功投递的订阅者数。"""
        self._latest[datasource_id] = {"frame": frame, "at": time.monotonic()}
        self._evict_latest()
        delivered = 0
        for q in list(self._subs.get(datasource_id, set())):
            try:
                q.put_nowait(frame)
                delivered += 1
            except asyncio.QueueFull:
                # 慢消费者：丢最旧、放最新
                try:
                    q.get_nowait()
                    q.put_nowait(frame)
                    delivered += 1
                except Exception:  # noqa: BLE001 — 广播不能因单个消费者异常中断
                    pass
        return delivered

    def _evict_latest(self) -> None:
        """缓存治理：先按 TTL 过期，再按容量 LRU 淘汰（防长跑内存单调增长）。"""
        now = time.monotonic()
        expired = [k for k, v in self._latest.items() if now - v.get("at", now) > LATEST_TTL_SECONDS]
        for k in expired:
            self._latest.pop(k, None)

        overflow = len(self._latest) - MAX_LATEST_ENTRIES
        if overflow > 0:
            oldest = sorted(self._latest.items(), key=lambda kv: kv[1].get("at", 0))[:overflow]
            for k, _ in oldest:
                self._latest.pop(k, None)

    def get_latest(self, datasource_id: str) -> Optional[dict]:
        """取最近一帧；超过 TTL 视为无缓存（返回 None → 上层回退演示数据）。"""
        entry = self._latest.get(datasource_id)
        if not entry:
            return None
        if time.monotonic() - entry.get("at", 0) > LATEST_TTL_SECONDS:
            self._latest.pop(datasource_id, None)
            return None
        return entry.get("frame")

    # ---------- 观测 ----------

    def subscriber_count(self, datasource_id: Optional[str] = None) -> int:
        if datasource_id is None:
            return sum(len(v) for v in self._subs.values())
        return len(self._subs.get(datasource_id, set()))

    def stats(self) -> dict:
        return {
            "datasources": len(self._subs),
            "subscribers": self.subscriber_count(),
            "cached_frames": len(self._latest),
        }


# 进程内单例
dashboard_ws_hub = DashboardWSHub()
