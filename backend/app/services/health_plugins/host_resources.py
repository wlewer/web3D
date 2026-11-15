# -*- coding: utf-8 -*-
"""插件：主机资源（可用内存 / 磁盘空间）

为什么需要：页面 RESULT_CODE_KILLED 与"后端莫名重启"很可能不是代码 bug，而是机器资源见底。
只看应用层错误会误判为崩溃，必须有主机资源这条基线。

判据：
  · 可用内存 < 8% 或 <1.5GB → high；<15% → medium
  · 项目盘剩余 <3GB → high；<10GB → medium
边界：只读系统指标，不做任何清理。
"""
import shutil
import sys

from app.config import settings as app_settings
from app.services.platform_health import register_check, Ctx


def _mem() -> tuple[float, float]:
    """返回 (可用字节, 总字节)；取不到返回 (0,0)。"""
    try:
        if sys.platform == "win32":
            import ctypes

            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [("dwLength", ctypes.c_ulong), ("dwMemoryLoad", ctypes.c_ulong),
                            ("ullTotalPhys", ctypes.c_ulonglong), ("ullAvailPhys", ctypes.c_ulonglong),
                            ("ullTotalPageFile", ctypes.c_ulonglong), ("ullAvailPageFile", ctypes.c_ulonglong),
                            ("ullTotalVirtual", ctypes.c_ulonglong), ("ullAvailVirtual", ctypes.c_ulonglong),
                            ("ullAvailExtendedVirtual", ctypes.c_ulonglong)]

            st = MEMORYSTATUSEX()
            st.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(st)):
                return float(st.ullAvailPhys), float(st.ullTotalPhys)
            return 0.0, 0.0
        info = {}
        with open("/proc/meminfo", "r", encoding="utf-8") as f:
            for line in f:
                k, v = line.split(":", 1)
                info[k.strip()] = int(v.strip().split()[0]) * 1024
        return float(info.get("MemAvailable", 0)), float(info.get("MemTotal", 0))
    except Exception:  # noqa: BLE001
        return 0.0, 0.0


@register_check("host_resources", scope="infra", order=15, title="主机资源（可用内存/磁盘）",
                default_severity="medium", module="健康巡检 / 主机",
                route="/admin/settings/platform-health",
                description="可用内存与项目盘剩余空间；资源见底会直接导致渲染进程/后端进程被杀，是'崩溃'类问题的基线。",
                boundary="只读系统指标，不做清理。")
def check_host_resources(ctx: Ctx) -> list:
    out = []
    avail, total = _mem()
    if total > 0:
        pct = avail / total * 100
        gb = avail / 1024 ** 3
        if pct < 8 or gb < 1.5:
            out.append({"kind": "low_memory", "severity": "high", "subject": "host",
                        "detail": f"可用内存仅 {gb:.1f}GB（{pct:.0f}%）；浏览器/后端很可能被系统杀掉（表现为 RESULT_CODE_KILLED/进程重启）。"})
        elif pct < 15:
            out.append({"kind": "low_memory", "severity": "medium", "subject": "host",
                        "detail": f"可用内存 {gb:.1f}GB（{pct:.0f}%）；建议关闭多余标签/大模型预览，避免渲染进程被 OOM 杀掉。"})
    try:
        du = shutil.disk_usage(str(app_settings.PROJECT_ROOT))
        free_gb = du.free / 1024 ** 3
        if free_gb < 3:
            out.append({"kind": "low_disk", "severity": "high", "subject": "disk",
                        "detail": f"项目盘仅剩 {free_gb:.1f}GB；写盘失败会连带任务/日志/数据库异常。"})
        elif free_gb < 10:
            out.append({"kind": "low_disk", "severity": "medium", "subject": "disk",
                        "detail": f"项目盘剩余 {free_gb:.1f}GB；建议清理临时产物（系统管理 → 临时产物清理）。"})
    except Exception:  # noqa: BLE001
        pass
    return out
