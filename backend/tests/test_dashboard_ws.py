"""
WS 端点测试（S1-3）
====================
分两层：
1. **握手鉴权集成测试**（`TestClient.websocket_connect`）：无 token / 无效 token → 4401。
   注：仅覆盖「服务端主动关闭」路径——该路径无需维持活跃会话，可在不进入
   TestClient context（不触发 lifespan）的前提下稳定运行。
2. **协议参数单元测试**：采样间隔归一 `clamp_interval`（上下限夹取）。
   WS 的 subscribe 分支逻辑薄（字典分发），把有边界语义的部分抽成纯函数单测，
   避免依赖不稳定的长连接测试环境。

成功采样链路（真实数据源 + 推流 + 落库）由 `test_metric_series` / `test_datasources` 覆盖。
"""
import os
import sys
from types import SimpleNamespace

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from app.api.v1 import dashboard as dashboard_module
from app.api.v1.dashboard import DEFAULT_INTERVAL, MAX_INTERVAL, MIN_INTERVAL, clamp_interval
from app.database import get_db
from app.main import app

WS_PATH = "/api/v1/dashboard/ws"
USER_ID = "ws-user-1"


class _FakeResult:
    def __init__(self, value):
        self._value = value

    def scalar_one_or_none(self):
        return self._value


class _FakeSession:
    """假会话：仅供 _ws_authenticate 的 select(User) 使用。"""

    def __init__(self, user):
        self._user = user

    async def execute(self, *_args, **_kwargs):
        return _FakeResult(self._user)


@pytest.fixture
def ws_client(monkeypatch):
    user = SimpleNamespace(
        id=USER_ID, username="ws", status="active", role="user", tenant_id=None
    )

    async def override_get_db():
        yield _FakeSession(user)

    async def _not_blacklisted(_token: str) -> bool:
        return False

    # 屏蔽 Redis 依赖，保证离线可复现
    monkeypatch.setattr(dashboard_module, "is_token_blacklisted", _not_blacklisted)

    app.dependency_overrides[get_db] = override_get_db
    client = TestClient(app)
    yield client
    client.close()
    app.dependency_overrides.clear()


# ==================== 1. 握手鉴权 ====================

def test_ws_rejects_without_token(ws_client):
    with pytest.raises(WebSocketDisconnect) as exc:
        with ws_client.websocket_connect(WS_PATH):
            pass
    assert exc.value.code == 4401


def test_ws_rejects_invalid_token(ws_client):
    with pytest.raises(WebSocketDisconnect) as exc:
        with ws_client.websocket_connect(f"{WS_PATH}?token=not-a-jwt"):
            pass
    assert exc.value.code == 4401


# ==================== 2. 采样间隔归一（含上下限防护） ====================

def test_clamp_interval_defaults_when_missing():
    assert clamp_interval(None, None) == DEFAULT_INTERVAL
    assert clamp_interval("", None) == DEFAULT_INTERVAL


def test_clamp_interval_uses_datasource_fallback():
    assert clamp_interval(None, 12) == 12


def test_clamp_interval_enforces_lower_bound():
    assert clamp_interval(1, None) == MIN_INTERVAL
    assert clamp_interval(-100, None) == MIN_INTERVAL


def test_clamp_interval_enforces_upper_bound():
    """★ 上限防护：防超大 interval 绕过（保证语义一致、可预期）。"""
    assert clamp_interval(10 ** 9, None) == MAX_INTERVAL


def test_clamp_interval_handles_invalid_value():
    assert clamp_interval("abc", None) == DEFAULT_INTERVAL
    assert clamp_interval(object(), 7) == 7


def test_clamp_interval_accepts_valid_value():
    assert clamp_interval(30, None) == 30
