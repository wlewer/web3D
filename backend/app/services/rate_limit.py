"""匿名端点内存滑动窗口限流（数据源处理设计 v1.0 §5.2 / P2）。

适用场景：单进程 FastAPI 的轻量限流（展厅匿名取帧/取历史）。
- 纯内存、无外部依赖；进程重启即清零（匿名限流可接受）；
- 多副本部署时每副本独立计数 —— 如需全局精确限流，接网关（Go API Gateway 已有限流）。
"""
from __future__ import annotations

import threading
import time
from collections import deque


class SlidingWindowLimiter:
    """按 key（如 client IP）的滑动窗口计数限流：窗口内命中数超过 max_events → 拒绝。"""

    def __init__(self, max_events: int, window_seconds: float):
        self.max_events = int(max_events)
        self.window = float(window_seconds)
        self._hits: dict[str, deque[float]] = {}
        self._lock = threading.Lock()

    def hit(self, key: str, *, now: float | None = None) -> bool:
        """记录一次命中；返回 True=放行，False=超限拒绝。"""
        t = time.monotonic() if now is None else now
        with self._lock:
            q = self._hits.get(key)
            if q is None:
                q = deque()
                self._hits[key] = q
            cutoff = t - self.window
            while q and q[0] <= cutoff:
                q.popleft()
            if len(q) >= self.max_events:
                # 顺带清理其它长期不活跃的 key，防 dict 无限膨胀
                if len(self._hits) > 4096:
                    stale = [k for k, v in self._hits.items() if not v or v[-1] <= cutoff]
                    for k in stale:
                        self._hits.pop(k, None)
                return False
            q.append(t)
            return True


#: 匿名面板端点共享限流器：每 IP 60 次/分钟（panel-frame 与 panel-history 合并计数）
PANEL_RATE_LIMITER = SlidingWindowLimiter(max_events=60, window_seconds=60.0)

#: 语音导览预热（**已鉴权**端点，按 **user id** 计数）：每用户 30 次/分钟。
#: 该端点每次未命中都会**出网调用 TTS**，必须自行节流；命中缓存时几乎零成本，
#: 故配额给得宽松，正常编辑（反复开关发布弹窗）远打不到。
#: 超限被前端 `warmAudioGuide` 静默吸收（返回 0）⇒ **不影响发布**。
AUDIO_WARM_LIMITER = SlidingWindowLimiter(max_events=30, window_seconds=60.0)
