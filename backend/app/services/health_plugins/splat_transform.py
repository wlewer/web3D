# -*- coding: utf-8 -*-
"""插件：splat-transform CLI 依赖（pipeline）。LOD 转换 / 碰撞体素化都依赖它。"""
import shutil

from app.services.platform_health import register_check, Ctx, ROOT

_LOCAL_CLI = ROOT / "node_modules" / "@playcanvas" / "splat-transform" / "bin" / "cli.mjs"


@register_check("dependency_splat_transform", scope="pipeline", order=70,
                title="依赖：splat-transform CLI（LOD/碰撞）", default_severity="high",
                module="LOD / 碰撞", route="/admin/settings/model-convert", entry="ModelConvertPage",
                description="确认 LOD 转换 / 碰撞体素化所需的 splat-transform 可用"
                            "（全局 CLI 或仓库 node_modules 内的 cli.mjs，与运行时选择一致）。",
                boundary="只检测可用性，不自动安装依赖（装包属外部变更，需人工确认）。")
def check_splat_cli(ctx: Ctx) -> list:
    global_ok = bool(shutil.which("splat-transform.cmd") or shutil.which("splat-transform"))
    if global_ok or _LOCAL_CLI.is_file():
        return []
    return [{"kind": "dependency_missing", "severity": "high", "subject": "splat-transform",
             "detail": "找不到 splat-transform（全局 PATH 与仓库 node_modules 均无），"
                       "LOD 转换 / 碰撞体素化都会失败；安装：npm i @playcanvas/splat-transform"}]
