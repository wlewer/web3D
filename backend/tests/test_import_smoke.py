"""
导入冒烟 —— CI 防线（test 不该只测函数，也要测「整棵树能不能立起来」）
======================================================================
★ 起因（真实事故，2026-10-18 发现）：
  `app/api/v1/scenes.py:51` 顶层 `from app.services.media_faststart import ensure_web_codec`，
  但该文件**从未入库**（本地磁盘上有 ⇒ 开发者一切正常、单测也全绿），
  结果**全新 clone / CI / 别人拉代码 ⇒ ModuleNotFoundError，后端根本起不来**。
  这类问题单测测不出来，因为每个测试都在**本地工作区**跑，缺文件察觉不到。

★ 防线：把 `app/api/v1/**` 每个路由模块**真的 import 一遍**（含 numpy 之外的全部依赖链）。
  任何一个模块缺依赖都会在这里炸掉，而不是等到部署时。

★ 阴性对照：删掉 `app/services/media_faststart.py` ⇒ 本文件立刻变红
  （且这是唯一能在缺失文件情况下仍然生效的对照，因为脚本脱落它就是它的存在前提）。
"""
from __future__ import annotations

import importlib
import pkgutil
from pathlib import Path

import pytest

V1_DIR = Path(__file__).resolve().parents[1] / "app" / "api" / "v1"

ROUTE_MODULES = sorted(
    name for _, name, _ in pkgutil.iter_modules([str(V1_DIR)]) if name != "__init__"
)


@pytest.mark.parametrize("name", ROUTE_MODULES)
def test_route_module_importable(name: str) -> None:
    """路由模块必须可导入 —— 缺任何一个被 import 的模块都会在这里失败。"""
    module = importlib.import_module(f"app.api.v1.{name}")
    assert module is not None


def test_route_modules_discovered() -> None:
    """★ 防止本冒烟自己失效：万一目录路径写错，收集到 0 个模块会假绿。"""
    assert len(ROUTE_MODULES) >= 5, f"只发现 {len(ROUTE_MODULES)} 个路由模块，目录可能写错"


def test_scenes_service_dependency_present() -> None:
    """★ 事故专项：scenes.py 依赖的 services 模块必须真实存在（不只是 import 成功）。

    `import pandas` 这类第三方依赖缺失会由上面两条盖住；本条专治
    「项目内文件被忘了入库」——那种错误在工作区里**永远绿**，只有干净检出才可见。
    """
    services_dir = Path(__file__).resolve().parents[1] / "app" / "services"
    missing = [
        f"app.services.{name}"
        for name in ("media_faststart",)
        if not (services_dir / f"{name}.py").exists()
    ]
    assert missing == [], f"这些模块被代码 import 但文件不在库里：{missing}"
