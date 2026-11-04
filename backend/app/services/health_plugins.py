# -*- coding: utf-8 -*-
"""业务侧巡检插件示例（演示"任何模块都能注册自己的检查项"）。

约定：本文件在 platform_health 末尾被自动 import；任何模块也可以用同样方式
`from app.services.platform_health import register_check` 注册检查项 —— 后台
「平台健康」页会自动列出（scope/title/fixable），无需改页面或路由。

这里的两个示例都是**真实依赖**：缺了它们，视频抽帧 / LOD 与碰撞转换会直接不可用。
"""
import shutil

from app.services.platform_health import register_check, Ctx


@register_check("dependency_splat_transform", scope="pipeline", order=70,
                title="依赖：splat-transform CLI（LOD/碰撞）")
def check_splat_cli(ctx: Ctx) -> list:
    if shutil.which("splat-transform.cmd") or shutil.which("splat-transform"):
        return []
    return [{"kind": "dependency_missing", "severity": "high", "subject": "splat-transform",
             "detail": "找不到 splat-transform 命令（LOD 转换 / 碰撞体素化都会失败）"
                       "；安装：npm i -g @playcanvas/splat-transform"}]


@register_check("dependency_opencv", scope="media", order=80, title="依赖：opencv（视频抽帧）")
def check_opencv(ctx: Ctx) -> list:
    """抽帧真正依赖 cv2.VideoCapture（media.py:123）；ffmpeg 只在个别冷门容器才需要，
    不作为硬依赖（避免误报）。"""
    try:
        import cv2  # noqa: F401
        return []
    except Exception as e:  # noqa: BLE001
        return [{"kind": "dependency_missing", "severity": "high", "subject": "opencv-python",
                 "detail": f"import cv2 失败（视频抽帧不可用）：{type(e).__name__}: {e}"}]
