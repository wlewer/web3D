"""
数据源服务（twin_datasources）
===============================
职责：CRUD / 密钥加密与脱敏 / 归属隔离 / 端点安全校验 / 连接测试。

安全（S1 质量审查后加固）
-------------------------
- `config` 整体 Fernet 加密（复用 `services/llm/crypto.py`，Key 来自 env.LLM_KEY_ENCRYPTION_KEY）。
- 返回前端前脱敏：键名匹配 key/secret/password/token/auth/credential/sign 的值打码 `***`。
- **防脱敏值回填覆盖**：前端若把 `***` 原样回填提交，合并时**跳过**该键（保留真实密钥）。
- **SSRF 防护**：建/改时做协议+主机名/IP 字面量校验（不查 DNS）；
  取数/连接测试时再做 DNS 解析后的私网/元数据地址拒绝（见 `endpoint_guard`）。
- 归属隔离 `_scoped()`：平台管理员（role=admin 且 tenant_id 为空）可见全部；
  其余用户仅可见/可改 `created_by == 自己` 的记录。
"""
from __future__ import annotations

import json
import re
import time
from typing import Any, Optional

import httpx
from fastapi import HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.datasource import TwinDatasource
from app.models.user import User
from app.schemas.datasource import (
    DatasourceCreate,
    DatasourceTestResult,
    DatasourceUpdate,
)
from app.services.endpoint_guard import (
    EndpointRejected,
    validate_endpoint,
    validate_endpoint_resolved,
)
from app.services.llm.crypto import decrypt_enc, encrypt_plain

# 视为敏感的键名（命中即打码 / 计数）
SECRET_KEY_RE = re.compile(r"(key|secret|password|passwd|token|auth|credential|sign)", re.I)
MASK = "***"
DEFAULT_TIMEOUT = 8.0
DEFAULT_REFRESH_INTERVAL = 30
# 单次取数/测试允许读取的最大响应体（防大响应 OOM）
MAX_RESPONSE_BYTES = 1024 * 1024


# ==================== 加密 / 脱敏 ====================

def encrypt_config(config: Optional[dict]) -> str:
    """连接配置 dict → 密文（空配置返回空串）。"""
    if not config:
        return ""
    return encrypt_plain(json.dumps(config, ensure_ascii=False))


def decrypt_config(enc: Optional[str]) -> dict:
    """密文 → 连接配置 dict（解密失败/损坏返回空 dict，不抛异常）。"""
    if not enc:
        return {}
    raw = decrypt_enc(enc)
    if not raw:
        return {}
    try:
        obj = json.loads(raw)
    except Exception:
        return {}
    return obj if isinstance(obj, dict) else {}


def _mask_value(value: Any) -> Any:
    if isinstance(value, dict):
        out: dict[str, Any] = {}
        for k, v in value.items():
            if SECRET_KEY_RE.search(str(k)) and v:
                out[k] = MASK
            else:
                out[k] = _mask_value(v)
        return out
    if isinstance(value, list):
        return [_mask_value(i) for i in value]
    return value


def mask_config(config: Optional[dict]) -> dict:
    """脱敏后的连接配置（前端可见）。"""
    if not isinstance(config, dict):
        return {}
    return _mask_value(config)


def has_secret(config: Optional[dict]) -> bool:
    """配置中是否存在非空密钥字段。"""
    if not isinstance(config, dict):
        return False

    def walk(obj: Any) -> bool:
        if isinstance(obj, dict):
            for k, v in obj.items():
                if SECRET_KEY_RE.search(str(k)) and v:
                    return True
                if walk(v):
                    return True
        elif isinstance(obj, list):
            return any(walk(i) for i in obj)
        return False

    return walk(config)


def to_out(ds: TwinDatasource) -> dict:
    """ORM → 响应 dict（config 已脱敏）。"""
    cfg = decrypt_config(ds.config_enc)
    return {
        "id": ds.id,
        "name": ds.name,
        "type": ds.type,
        "config": mask_config(cfg),
        "has_secret": has_secret(cfg),
        "refresh_interval": ds.refresh_interval,
        "is_active": bool(ds.is_active),
        "created_at": ds.created_at.isoformat() if ds.created_at else None,
        "updated_at": ds.updated_at.isoformat() if ds.updated_at else None,
    }


# ==================== 端点安全（SSRF 防护，同步层） ====================

def assert_endpoint_allowed(ds_type: str, config: Optional[dict]) -> None:
    """
    建/改时的端点校验（协议白名单 + 主机名/IP 字面量；**不查 DNS**，保证可离线复现）。

    违规 → HTTPException 400（fail-fast，不落库）。
    """
    if not isinstance(config, dict):
        return
    endpoint = str(config.get("endpoint") or config.get("url") or "").strip()
    if not endpoint:
        return
    try:
        validate_endpoint(endpoint, allow_ws=(ds_type == "ws"))
    except EndpointRejected as exc:
        raise HTTPException(status_code=400, detail=f"数据源端点不被允许：{exc}") from exc


# ==================== 归属隔离 ====================

def _is_platform_admin(user: User) -> bool:
    """平台超管：admin 角色 + 无租户关联（可见全部数据源）。"""
    return getattr(user, "role", None) == "admin" and getattr(user, "tenant_id", None) is None


def can_access(user: User, ds: TwinDatasource) -> bool:
    """
    归属判定**单一真源**（HTTP 路径与 WS 后台任务共用，避免两套逻辑漂移）。
    """
    if _is_platform_admin(user):
        return True
    return getattr(ds, "created_by", None) == getattr(user, "id", None)


def _scoped(stmt, user: User):
    """非平台管理员 → 仅限自己创建的记录（与 `can_access` 语义一致）。"""
    if _is_platform_admin(user):
        return stmt
    return stmt.where(TwinDatasource.created_by == getattr(user, "id", None))


# ==================== CRUD ====================

async def list_datasources(
    db: AsyncSession, user: User, *, type_filter: Optional[str] = None
) -> list[TwinDatasource]:
    stmt = select(TwinDatasource).order_by(TwinDatasource.updated_at.desc())
    stmt = _scoped(stmt, user)
    if type_filter:
        stmt = stmt.where(TwinDatasource.type == type_filter)
    res = await db.execute(stmt)
    return list(res.scalars().all())


async def get_datasource(
    db: AsyncSession, user: User, ds_id: str
) -> TwinDatasource:
    """按 ID 取数据源（带归属校验，不存在/越权一律 404，避免探测）。"""
    stmt = _scoped(select(TwinDatasource).where(TwinDatasource.id == ds_id), user)
    res = await db.execute(stmt)
    ds = res.scalar_one_or_none()
    if ds is None:
        raise HTTPException(status_code=404, detail="数据源不存在")
    return ds


async def create_datasource(
    db: AsyncSession, user: User, payload: DatasourceCreate
) -> TwinDatasource:
    assert_endpoint_allowed(payload.type, payload.config)
    ds = TwinDatasource(
        tenant_id=getattr(user, "tenant_id", None),
        created_by=getattr(user, "id", None),
        name=payload.name.strip(),
        type=payload.type,
        config_enc=encrypt_config(payload.config),
        refresh_interval=payload.refresh_interval,
        is_active=True,
    )
    db.add(ds)
    await db.commit()
    await db.refresh(ds)
    return ds


def _deep_merge_config(old: dict, new: dict) -> dict:
    """
    连接配置**递归**合并：
      - 值等于脱敏掩码 `MASK`（任意深度）→ 跳过（防前端回填 `***` 覆盖真实密钥）
      - 值为 None/空串 → 删除该键（显式清除）
      - 双方都是 dict → 递归合并（否则整键替换）
      - 其余 → 覆盖
    """
    out = dict(old)
    for key, value in new.items():
        if isinstance(value, str) and value == MASK:
            continue
        if value is None or value == "":
            out.pop(key, None)
            continue
        if isinstance(value, dict) and isinstance(out.get(key), dict):
            out[key] = _deep_merge_config(out[key], value)
            continue
        out[key] = value
    return out


async def update_datasource(
    db: AsyncSession, user: User, ds_id: str, payload: DatasourceUpdate
) -> TwinDatasource:
    ds = await get_datasource(db, user, ds_id)
    if payload.name is not None:
        ds.name = payload.name.strip()
    if payload.refresh_interval is not None:
        ds.refresh_interval = payload.refresh_interval
    if payload.is_active is not None:
        ds.is_active = payload.is_active
    if payload.config is not None:
        # ★ 空 dict 视为「保留原配置」：避免前端表单回填（脱敏值）时把真实密钥清空
        if payload.config:
            merged = _deep_merge_config(decrypt_config(ds.config_enc), payload.config)
            assert_endpoint_allowed(ds.type, merged)
            ds.config_enc = encrypt_config(merged)
    await db.commit()
    await db.refresh(ds)
    return ds


async def delete_datasource(db: AsyncSession, user: User, ds_id: str) -> None:
    """删除数据源。

    注：引用阻断（被看板区块/实体绑定引用时拒绝删除）在 S4 接入
    `dashboard_blocks` / `twin_entity_bindings` 后启用；当前阶段先允许删除。
    """
    ds = await get_datasource(db, user, ds_id)
    # ★ 级联清理该数据源的时序点（metric_series 无外键，须显式删除，防孤儿数据残留）
    #   局部 import 避免顶层循环依赖（datasource_service ↔ metric_series_service）
    from app.services.metric_series_service import purge_by_datasource

    await purge_by_datasource(db, ds.id)
    await db.delete(ds)
    await db.commit()


# ==================== 连接测试 ====================

async def _test_rest(config: dict) -> DatasourceTestResult:
    endpoint = str(config.get("endpoint") or config.get("url") or "").strip()
    if not endpoint:
        return DatasourceTestResult(ok=False, type="rest", error="缺少 endpoint")

    # ★ SSRF 防护：DNS 解析后拒绝内网/保留地址
    try:
        await validate_endpoint_resolved(endpoint)
    except EndpointRejected as exc:
        return DatasourceTestResult(ok=False, type="rest", error=f"端点被拒绝：{exc}")

    method = str(config.get("method") or "GET").upper()
    headers = config.get("headers") or {}
    params = config.get("params") or {}
    try:
        timeout = float(config.get("timeout") or DEFAULT_TIMEOUT)
    except (TypeError, ValueError):
        timeout = DEFAULT_TIMEOUT

    start = time.perf_counter()
    try:
        # ★ 2026-11-09（与 /scenes/media-proxy 同源问题）：本机 NO_PROXY 含 `[::1]`，
        #   httpx 0.26 在构造期解析环境代理会抛 InvalidURL(`Invalid port: ':1]'`) ⇒ 取数恒失败。
        #   数据连接只走直连（信任环境代理还会被当成跳板），故 trust_env=False。
        async with httpx.AsyncClient(timeout=timeout, follow_redirects=False, trust_env=False) as client:
            async with client.stream(method, endpoint, headers=headers, params=params) as resp:
                status_code = resp.status_code
                length = resp.headers.get("content-length")
                if length and length.isdigit() and int(length) > MAX_RESPONSE_BYTES:
                    return DatasourceTestResult(
                        ok=False,
                        type="rest",
                        latency_ms=int((time.perf_counter() - start) * 1000),
                        status_code=status_code,
                        error=f"响应过大（{length} 字节，上限 {MAX_RESPONSE_BYTES}）",
                    )
                body = await resp.aread()
        latency = int((time.perf_counter() - start) * 1000)
        if len(body) > MAX_RESPONSE_BYTES:
            return DatasourceTestResult(
                ok=False,
                type="rest",
                latency_ms=latency,
                status_code=status_code,
                error=f"响应过大（超过 {MAX_RESPONSE_BYTES} 字节）",
            )
        text = body.decode("utf-8", errors="replace")
        # 与取数侧口径一致：4xx 视为失败（401/404 属配置错误，不该报「连接成功」）
        ok = status_code < 400
        return DatasourceTestResult(
            ok=ok,
            type="rest",
            latency_ms=latency,
            status_code=status_code,
            sample=text[:300],
            error=None if ok else f"HTTP {status_code}",
        )
    except Exception as exc:  # noqa: BLE001 — 测试端点必须吞异常并如实返回
        # 注：httpx 部分异常 str() 为空串 → 回退类名，保证 error 可读（前端排障用）
        return DatasourceTestResult(
            ok=False,
            type="rest",
            latency_ms=int((time.perf_counter() - start) * 1000),
            error=(str(exc) or exc.__class__.__name__)[:300],
        )


async def _test_ws(config: dict) -> DatasourceTestResult:
    """WS 连接测试：仅校验地址格式（真实连通性在订阅时建立）。

    与 `api/v1/settings.py` 的「ws→http 健康检查」不同，这里不发网络请求——
    避免把「对端未实现 HTTP GET」误判为失败。
    """
    endpoint = str(config.get("endpoint") or config.get("url") or "").strip()
    if not endpoint:
        return DatasourceTestResult(ok=False, type="ws", error="缺少 endpoint")
    try:
        validate_endpoint(endpoint, allow_ws=True)
    except EndpointRejected as exc:
        return DatasourceTestResult(ok=False, type="ws", error=f"端点被拒绝：{exc}")
    return DatasourceTestResult(
        ok=True,
        type="ws",
        latency_ms=0,
        sample="WebSocket 地址格式正确（连通性将在订阅时建立）",
    )


async def test_datasource(
    db: AsyncSession, user: User, ds_id: str
) -> DatasourceTestResult:
    ds = await get_datasource(db, user, ds_id)
    config = decrypt_config(ds.config_enc)
    if ds.type == "rest":
        return await _test_rest(config)
    if ds.type == "ws":
        return await _test_ws(config)
    return DatasourceTestResult(
        ok=False, type=ds.type, error=f"暂不支持测试类型：{ds.type}"
    )
