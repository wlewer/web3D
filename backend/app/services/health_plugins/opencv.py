# -*- coding: utf-8 -*-
"""插件：opencv 依赖（media）。视频抽帧依赖 cv2.VideoCapture。"""
from app.services.platform_health import register_check, Ctx


@register_check("dependency_opencv", scope="media", order=80, cache_ttl=600, title="依赖：opencv（视频抽帧）",
                default_severity="high", module="视频抽帧",
                route="/admin/media/video-imgs", entry="VideoToImgsPage",
                description="抽帧真正依赖 cv2.VideoCapture（media.py）；import 失败则视频抽帧不可用。",
                boundary="ffmpeg 仅个别冷门容器需要，不作硬依赖（避免误报）；只检测不安装。")
def check_opencv(ctx: Ctx) -> list:
    try:
        import cv2  # noqa: F401
        return []
    except Exception as e:  # noqa: BLE001
        return [{"kind": "dependency_missing", "severity": "high", "subject": "opencv-python",
                 "detail": f"import cv2 失败（视频抽帧不可用）：{type(e).__name__}: {e}"}]
