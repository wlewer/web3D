# -*- coding: utf-8 -*-
"""业务侧巡检插件示例（演示"任何模块都能注册自己的检查项"）。

约定：本文件在 platform_health 末尾被自动 import；任何模块也可以用同样方式
`from app.services.platform_health import register_check` 注册检查项 —— 后台
「平台健康」页会自动列出（scope/title/fixable），无需改页面或路由。

这里的两个示例都是**真实依赖**：缺了它们，视频抽帧 / LOD 与碰撞转换会直接不可用。
"""
import shutil
from pathlib import Path

from app.services.platform_health import register_check, Ctx, ROOT

_LOCAL_CLI = ROOT / "node_modules" / "@playcanvas" / "splat-transform" / "bin" / "cli.mjs"


@register_check("dependency_splat_transform", scope="pipeline", order=70,
                title="依赖：splat-transform CLI（LOD/碰撞）", default_severity="high",
                module="LOD / 碰撞", route="/admin/settings/model-convert", entry="ModelConvertPage",
                description="确认 LOD 转换 / 碰撞体素化所需的 splat-transform 可用"
                            "（全局 CLI 或仓库 node_modules 内的 cli.mjs，与运行时选择一致）。",
                boundary="只检测可用性，不自动安装依赖（装包属外部变更，需人工确认）。")
def check_splat_cli(ctx: Ctx) -> list:
    # ★ 与 model_convert._splat_transform_cmd 的真实来源对齐：全局 PATH **或** 仓库内
    #   node_modules 的 cli.mjs 任一可用即算就绪。旧实现只查 shutil.which ⇒ 装了本地
    #   依赖但没全局命令时会**误报缺失**（无端红灯），这里修正该误报。
    global_ok = bool(shutil.which("splat-transform.cmd") or shutil.which("splat-transform"))
    if global_ok or _LOCAL_CLI.is_file():
        return []
    return [{"kind": "dependency_missing", "severity": "high", "subject": "splat-transform",
             "detail": "找不到 splat-transform（全局 PATH 与仓库 node_modules 均无），"
                       "LOD 转换 / 碰撞体素化都会失败；安装：npm i @playcanvas/splat-transform"}]


@register_check("dependency_opencv", scope="media", order=80, title="依赖：opencv（视频抽帧）",
                default_severity="high", module="视频抽帧",
                route="/admin/media/video-imgs", entry="VideoToImgsPage",
                description="抽帧真正依赖 cv2.VideoCapture（media.py）；import 失败则视频抽帧不可用。",
                boundary="ffmpeg 仅个别冷门容器需要，不作硬依赖（避免误报）；只检测不安装。")
def check_opencv(ctx: Ctx) -> list:
    """抽帧真正依赖 cv2.VideoCapture（media.py:123）；ffmpeg 只在个别冷门容器才需要，
    不作为硬依赖（避免误报）。"""
    try:
        import cv2  # noqa: F401
        return []
    except Exception as e:  # noqa: BLE001
        return [{"kind": "dependency_missing", "severity": "high", "subject": "opencv-python",
                 "detail": f"import cv2 失败（视频抽帧不可用）：{type(e).__name__}: {e}"}]
