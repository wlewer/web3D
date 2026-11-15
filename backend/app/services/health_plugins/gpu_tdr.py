# -*- coding: utf-8 -*-
"""插件：显卡驱动重置（TDR）——排查「Aw, Snap! RESULT_CODE_KILLED」的头号硬件原因

为什么需要（2026-11-12 实测）：本机 System 日志里 `Display id=4101 "显示器驱动程序 igfxn 已停止响应，
并且已成功恢复"` 7 天内出现 4 次。**显卡驱动被系统重置（TDR）时，Chrome 的 GPU 进程会崩，
正在渲染 3D 的标签会整页被杀**（页面显示 RESULT_CODE_KILLED，页内 JS 没有任何机会上报），
用户会误以为是"网页崩了/浏览器中毒了"。这条通道就是把硬件层的证据摆到巡检里。

判据：
  · 24h 内 ≥1 次 → medium（会偶发杀标签）
  · 24h 内 ≥3 次或 7 天 ≥5 次 → high（驱动/显存不稳，必须换驱动或降负载）
边界：只读 Windows 事件日志（wevtutil），非 Windows 直接跳过；不改任何系统设置。
"""
import json
import logging
import platform
import subprocess

from app.services.platform_health import register_check, Ctx

logger = logging.getLogger(__name__)


def _events(hours: int) -> list:
    """读 Display 驱动重置事件（4101=已恢复, 4102/4104=更严重）。只返回 dict 列表。"""
    if platform.system() != "Windows":
        return []
    ps = (
        "$h=(Get-Date).AddHours(-%d);"
        "Get-WinEvent -FilterHashtable @{LogName='System';ProviderName='Display';StartTime=$h} -ErrorAction SilentlyContinue |"
        " Select-Object -First 50 |"
        " ForEach-Object { [pscustomobject]@{ t=$_.TimeCreated.ToString('yyyy-MM-dd HH:mm:ss'); id=$_.Id; m=$_.Message } } |"
        " ConvertTo-Json -Compress"
    ) % hours
    try:
        out = subprocess.run(
            ["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-Command", ps],
            capture_output=True, timeout=25,
        )
        raw = out.stdout.decode("utf-8", "replace").strip()
        if not raw:
            return []
        data = json.loads(raw)
        return data if isinstance(data, list) else [data]
    except Exception as e:  # noqa: BLE001
        logger.debug("[gpu_tdr] 读取事件失败：%s", e)
        return []


@register_check("gpu_tdr", scope="infra", order=16, cache_ttl=600, title="显卡驱动重置（TDR）",
                default_severity="medium", module="健康巡检 / 硬件",
                route="/admin/settings/platform-health",
                description="读 Windows System 日志的 Display 4101/4102/4104：驱动被系统重置时，Chrome/Edge 的 GPU 进程与 3D 标签会被杀（RESULT_CODE_KILLED）。",
                boundary="只读事件日志；不修改驱动/系统设置。")
def check_gpu_tdr(ctx: Ctx) -> list:
    day = _events(24)
    if not day:
        return []
    week = len(_events(24 * 7))
    latest = day[0].get("t") or ""
    detail = (f"24 小时内显卡驱动重置 {len(day)} 次（最近 {latest}），7 天 {week} 次；"
              f"驱动重置会连带杀掉 Chrome/Edge 的 GPU 进程与正在渲染 3D 的标签（RESULT_CODE_KILLED）。")
    sev = "high" if (len(day) >= 3 or week >= 5) else "medium"
    return [{
        "kind": "gpu_tdr", "severity": sev, "subject": "display-driver",
        "detail": detail + " 处理：更新显卡驱动（优先厂商官网版）；仍复发则在该浏览器里对 3D 页降低画质/关闭硬件加速后对比。",
    }]
