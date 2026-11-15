"""
统一数据帧出口（dashboard frames）
===================================
`/api/v1/dashboard/frames`（拉取）与 `/api/v1/dashboard/ws`（推送）**共用**本层，
保证「一次取数语义」两处一致（S1-2）。

契约
----
- `resolve_json_path`：与前端 `binding/resolveJsonPath.ts` 同语义（点路径取数）。
- `fetch_raw`：rest → httpx（**SSRF 校验 + 有界读取**）；ws → 读中枢最新帧缓存。
- **实体作用域（S3）**：`entity_id` 通过 `{entity_id}` 占位符注入数据源请求的
  endpoint 与 params —— 这样「按实体下钻」对 REST 数据源**真正生效**
  （配置示例：`endpoint="https://api/devices/{entity_id}/metrics"`）。
  未使用占位符时行为不变（向后兼容）。
- `build_frame`：统一帧结构 `{datasource_id, updated_at, data, raw, fallback, error}`。
- **永不白屏**：取数失败/无数据源时回退演示数据并标 `fallback=True`（前端显「演示数据」角标）。

安全（S1 质量审查后加固）
------------------------
- 取数前 `validate_endpoint_resolved`：拒绝私网/环回/链路本地/保留地址（防 SSRF）。
  ★ 占位符替换在**校验之后**再做（先校验模板端点，避免替换后绕过校验）。
- `follow_redirects=False`：不跟随跳转（防跳转到内网）。
- 响应体上限 `MAX_RESPONSE_BYTES`：超限直接判错，避免大响应 OOM。
"""
from __future__ import annotations

import json
import math
import time
from datetime import datetime, timezone
from typing import Any, Optional

import httpx

from app.models.datasource import TwinDatasource
from app.services.datasource_service import decrypt_config
from app.services.endpoint_guard import EndpointRejected, validate_endpoint_resolved
from app.services.ws_hub import dashboard_ws_hub

DEFAULT_TIMEOUT = 8.0
# 单次取数允许读取的最大响应体（防大响应 OOM）
MAX_RESPONSE_BYTES = 1024 * 1024
# 实体占位符（S3）：endpoint / params 中出现即被替换为本次请求的 entity_id
ENTITY_PLACEHOLDER = "{entity_id}"


def resolve_json_path(obj: Any, path: str) -> Any:
    """按点路径取值（`env.temperature` / `series.0.v`），缺失返回 None。"""
    if not path:
        return obj
    cur = obj
    for seg in str(path).split("."):
        if seg == "":
            continue
        if isinstance(cur, dict):
            if seg not in cur:
                return None
            cur = cur[seg]
        elif isinstance(cur, list):
            try:
                cur = cur[int(seg)]
            except (ValueError, IndexError):
                return None
        else:
            return None
    return cur


def fallback_raw() -> dict:
    """无数据源/取数失败时的演示数据（确定性 + 时间分桶，保证「有变化但不乱跳」）。"""
    t = time.time()
    return {
        "env": {
            "temperature": round(22 + 3 * math.sin(t / 30), 2),
            "humidity": round(55 + 8 * math.sin(t / 45), 2),
        },
        "alarms": {"count": int(3 + 2 * abs(math.sin(t / 60)))},
        "stock": {"count": int(120 + 10 * math.sin(t / 90))},
        "power": {"kwh": round(320 + 40 * math.sin(t / 120), 1)},
    }


def _substitute_entity(template: Any, entity_id: Optional[str]) -> Any:
    """把字符串中的 `{entity_id}` 占位替换为实体 ID（无 entity_id 时原样返回）。"""
    if not entity_id or not isinstance(template, str):
        return template
    return template.replace(ENTITY_PLACEHOLDER, str(entity_id))


# ★ P1-4：entity_id 会拼进 URL，必须限字符集，否则可注入路径/查询/主机
_ENTITY_ID_ALLOWED = set(
    "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_.:-"
)


def is_safe_entity_id(entity_id: Any) -> bool:
    """实体 ID 白名单校验：1–64 位，仅允许字母数字与 `_ . : -`（拒绝 `/ @ ? # 空格` 等）。"""
    s = str(entity_id or "")
    return 1 <= len(s) <= 64 and all(c in _ENTITY_ID_ALLOWED for c in s)


def _substitute_params(params: Any, entity_id: Optional[str]) -> dict:
    """params 内的字符串值做实体占位替换（非字符串原样保留）。"""
    if not isinstance(params, dict):
        return {}
    if not entity_id:
        return params
    return {k: _substitute_entity(v, entity_id) for k, v in params.items()}


async def fetch_raw(
    ds: TwinDatasource,
    *,
    config: Optional[dict] = None,
    entity_id: Optional[str] = None,
) -> tuple[dict, Optional[str]]:
    """
    取原始帧数据。返回 `(raw, error)`；成功时 error 为 None。

    `entity_id` 会替换 endpoint/params 中的 `{entity_id}` 占位（S3 实体下钻）。
    """
    cfg = config if config is not None else decrypt_config(ds.config_enc)

    if ds.type == "rest":
        raw_endpoint = str(cfg.get("endpoint") or cfg.get("url") or "").strip()
        if not raw_endpoint:
            return {}, "数据源缺少 endpoint"

        # ★ SSRF 防护：先校验**模板端点**（未替换 placeholders）
        try:
            await validate_endpoint_resolved(raw_endpoint)
        except EndpointRejected as exc:
            return {}, f"端点被拒绝：{exc}"
        has_placeholder = ENTITY_PLACEHOLDER in raw_endpoint
        if has_placeholder and not entity_id:
            return {}, "该数据源端点含 {entity_id} 占位，但本次请求未提供实体 ID"
        # ★ P1-4：entity_id 会被拼进 URL，先做**白名单字符校验**
        #   （拒绝 `/ @ ? # 空格` 等，杜绝路径穿越 / 查询注入 / 主机改写）
        if entity_id and not is_safe_entity_id(entity_id):
            return {}, "entity_id 含非法字符（仅允许字母、数字与 _ . : -，长度 1–64）"

        # ★ 实体占位替换（S3：按实体下钻取数）
        endpoint = _substitute_entity(raw_endpoint, entity_id)
        params = _substitute_params(cfg.get("params") or {}, entity_id)

        # ★ P1-4：替换后**再次**校验最终真实地址。
        #   原先只校验模板端点即可放行，但若模板 host 命中
        #   `DATASOURCE_ENDPOINT_ALLOWLIST`，`endpoint_guard` 会跳过 IP 检查 →
        #   替换后即可指向任意私网地址（SSRF 绕过）。此处对最终 URL 复查一遍。
        if has_placeholder:
            try:
                await validate_endpoint_resolved(endpoint)
            except EndpointRejected as exc:
                return {}, f"端点被拒绝（实体替换后）：{exc}"

        method = str(cfg.get("method") or "GET").upper()
        try:
            timeout = float(cfg.get("timeout") or DEFAULT_TIMEOUT)
        except (TypeError, ValueError):
            timeout = DEFAULT_TIMEOUT

        try:
            async with httpx.AsyncClient(
                timeout=timeout, follow_redirects=False,
                trust_env=False,   # 同 media-proxy：NO_PROXY=[::1] 会让 httpx 构造期抛 InvalidURL
            ) as client:
                async with client.stream(
                    method,
                    endpoint,
                    headers=cfg.get("headers") or {},
                    params=params,
                ) as resp:
                    status_code = resp.status_code
                    if status_code >= 400:
                        return {}, f"HTTP {status_code}"
                    length = resp.headers.get("content-length")
                    if length and length.isdigit() and int(length) > MAX_RESPONSE_BYTES:
                        return {}, f"响应过大（{length} 字节，上限 {MAX_RESPONSE_BYTES}）"
                    body = await resp.aread()
            if len(body) > MAX_RESPONSE_BYTES:
                return {}, f"响应过大（超过 {MAX_RESPONSE_BYTES} 字节）"
            try:
                payload = json.loads(body)
            except Exception:  # noqa: BLE001 — 非 JSON 响应按解析失败处理
                return {}, "响应不是合法 JSON"
            if isinstance(payload, dict):
                return payload, None
            return {"data": payload}, None
        except Exception as exc:  # noqa: BLE001 — 取数失败不抛，交给调用方回退
            return {}, (str(exc) or exc.__class__.__name__)[:200]

    if ds.type == "ws":
        latest = dashboard_ws_hub.get_latest(ds.id)
        if latest is None:
            return {}, "WS 暂无帧（尚未收到推送或帧已过期）"
        raw = latest.get("raw") or latest.get("data") or {}
        return (raw if isinstance(raw, dict) else {}), None

    return {}, f"暂不支持类型 {ds.type}"


def map_fields(raw: dict, fields: Optional[dict[str, str]]) -> dict:
    """按 `{槽位: JSON路径}` 映射；未配置 fields 时原样返回 raw。"""
    if not fields:
        return raw
    return {slot: resolve_json_path(raw, path) for slot, path in fields.items()}


def build_frame(
    ds: Optional[TwinDatasource],
    *,
    raw: dict,
    fields: Optional[dict[str, str]] = None,
    entity_id: Optional[str] = None,
    error: Optional[str] = None,
    fallback: bool = False,
) -> dict:
    """构造统一帧结构（REST 响应与 WS 推送共用一个形状）。"""
    return {
        "datasource_id": ds.id if ds else None,
        "datasource_name": ds.name if ds else None,
        "datasource_type": ds.type if ds else None,
        "entity_id": entity_id,
        "updated_at": datetime.now(timezone.utc).isoformat(),
        "data": map_fields(raw, fields),
        "raw": raw,
        "fallback": fallback,
        "error": error,
    }
