# -*- coding: utf-8 -*-
"""漏 await 巡检插件的单测：判据双向有效 + 真源码零命中 + 插件已注册。"""
from app.services.health_plugins.unawaited_coroutine import (
    default_src_root, scan_tree, scan_unawaited)

_BUG = """
async def flush(): ...

async def main():
    flush()
"""

_LEGAL = """
import asyncio

async def flush(): ...
def alias(): ...
async def alias(): ...

async def main():
    await flush()
    t = flush()
    asyncio.run(flush())
    alias()
"""


def test_detects_bare_coroutine_call():
    hits = scan_unawaited(_BUG)
    assert [n for _l, n in hits] == ["flush"], "裸语句调用本模块协程必须命中"


def test_ignores_legal_shapes():
    assert scan_unawaited(_LEGAL) == [], "await/赋值/asyncio.run/同名歧义 都不该误报"


def test_broken_source_is_skipped_not_raised():
    assert scan_unawaited("def ( :") == []


def test_real_app_tree_is_clean():
    assert scan_tree(default_src_root()) == [], "backend/app 现有代码不得有漏 await"


def test_plugin_registered():
    from app.services import platform_health
    meta = [c for c in platform_health.registered() if c["name"] == "unawaited_coroutine"]
    assert meta, "插件未被自动发现（health_plugins 目录/命名不符合约定）"
    assert not meta[0].get("contract_errors"), f"插件契约违规：{meta[0]['contract_errors']}"
    assert meta[0]["scope"] == "pipeline"
