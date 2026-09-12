"""
数据源端点安全校验（SSRF 防护）
==================================
背景（S1 代码质量审查 P0）：数据源的 `endpoint` 由用户/租户指定，服务端会据此发起
httpx 请求 → 若不校验，可被用于探测内网（`http://127.0.0.1:8000/...`、
云元数据 `http://169.254.169.254/...`）。

两级校验
--------
- `validate_endpoint(url)`（同步，**建/改时调用**）：协议白名单 + 主机名/IP 字面量检查。
  不触发 DNS，保证离线/测试环境可确定复现。
- `await validate_endpoint_resolved(url)`（**取数/测试时调用**）：在同步校验之上再做
  DNS 解析，逐个 IP 拒绝私网/环回/链路本地/保留/组播。

★ 残留风险（已知取舍）：DNS 解析与实际连接之间存在 **TOCTOU（DNS rebinding）** 窗口。
  本层为第一道防线；生产环境如需更强，应配合出口代理/网络策略白名单。
★ 白名单：设置 `DATASOURCE_ENDPOINT_ALLOWLIST`（逗号分隔域名）可显式放开被拒域名，
  用于「确实要连内网私有化数据源」的部署场景。
"""
from __future__ import annotations

import asyncio
import ipaddress
import socket
from urllib.parse import urlparse

HTTP_SCHEMES = {"http", "https"}
WS_SCHEMES = {"ws", "wss"}
BLOCKED_HOSTNAMES = {
    "localhost",
    "metadata",
    "metadata.google.internal",
    "metadata.goog",
}


class EndpointRejected(ValueError):
    """端点被安全策略拒绝（调用方应转成 400 / 错误信息）。"""


def allowlist() -> list[str]:
    """从配置读取域名白名单（逗号分隔）。"""
    try:
        from app.config import settings

        raw = (getattr(settings, "DATASOURCE_ENDPOINT_ALLOWLIST", "") or "").strip()
    except Exception:  # noqa: BLE001 — 配置读取失败按「无白名单」处理
        raw = ""
    return [d.strip().lower() for d in raw.split(",") if d.strip()]


def _in_allowlist(host: str, allow: list[str]) -> bool:
    host = host.lower()
    return any(host == d or host.endswith("." + d) for d in allow)


def _reject_ip(ip: ipaddress._BaseAddress) -> bool:
    """私网/环回/链路本地/保留/组播/未指定 → 拒绝。"""
    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_reserved
        or ip.is_multicast
        or ip.is_unspecified
    )


def validate_endpoint(url: str, *, allow_ws: bool = False) -> str:
    """
    同步校验（不查 DNS）：协议白名单 + 主机名/IP 字面量检查。

    Returns: 规范化后的 url（原样返回，便于链式调用）
    Raises: EndpointRejected
    """
    raw = (url or "").strip()
    if not raw:
        raise EndpointRejected("endpoint 不能为空")

    parsed = urlparse(raw)
    schemes = HTTP_SCHEMES | (WS_SCHEMES if allow_ws else set())
    scheme = (parsed.scheme or "").lower()
    if scheme not in schemes:
        raise EndpointRejected(
            f"不支持的协议「{scheme or '(空)'}」，仅允许 {sorted(schemes)}"
        )

    host = parsed.hostname
    if not host:
        raise EndpointRejected("endpoint 缺少主机名")

    if _in_allowlist(host, allowlist()):
        return raw

    if host.lower() in BLOCKED_HOSTNAMES:
        raise EndpointRejected(f"禁止访问本机/元数据地址：{host}")

    # IP 字面量直接判定（无需 DNS）
    try:
        literal = ipaddress.ip_address(host)
    except ValueError:
        literal = None
    if literal is not None and _reject_ip(literal):
        raise EndpointRejected(f"禁止访问内网/保留地址：{literal}")

    return raw


def _resolve(host: str, port: int) -> list[str]:
    infos = socket.getaddrinfo(host, port, proto=socket.IPPROTO_TCP)
    return [info[4][0] for info in infos]


async def validate_endpoint_resolved(url: str, *, allow_ws: bool = False) -> str:
    """
    同步校验 + DNS 解析后逐 IP 拒绝内网/保留地址。

    Returns: 规范化后的 url
    Raises: EndpointRejected
    """
    validate_endpoint(url, allow_ws=allow_ws)

    parsed = urlparse(url.strip())
    host = parsed.hostname or ""
    if _in_allowlist(host, allowlist()):
        return url

    default_port = 443 if (parsed.scheme or "").lower() in {"https", "wss"} else 80
    port = parsed.port or default_port

    try:
        # socket.getaddrinfo 是阻塞调用 → 放线程池，避免卡住事件循环
        ips = await asyncio.to_thread(_resolve, host, port)
    except socket.gaierror as exc:
        raise EndpointRejected(f"域名无法解析：{host}（{exc}）") from exc
    except Exception as exc:  # noqa: BLE001
        raise EndpointRejected(f"域名解析失败：{host}（{exc}）") from exc

    for raw_ip in ips:
        try:
            ip = ipaddress.ip_address(raw_ip)
        except ValueError:
            continue
        if _reject_ip(ip):
            raise EndpointRejected(f"禁止访问内网/保留地址：{host} → {ip}")

    return url
