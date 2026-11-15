# -*- coding: utf-8 -*-
"""ADR-001 方向守卫（静态断言，零运行时开销）

把"不跑偏"变成可执行检查：
  1. 不得为 AI 新增独立页面/菜单（仅允许 assistant/logs/models/tools + 用户指定的 memory）
  2. 巡检页不得换皮肤（出现深色画布色值 / 自定义主题覆盖即失败）
  3. 巡检数据只允许一个前端入口（禁止出现第二套 health 查询实现）
  4. 全量扫描默认必须关闭（run_checks 默认不含 full_scan 项）

任一失败 = 方向跑偏，见 docs/02-设计文档/ADR-001-智能体方向定稿.md
"""
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
FE = ROOT / "src" / "web-frontend" / "src"
REGISTRY = FE / "admin" / "core" / "menu" / "registry.ts"
HEALTH_PAGE = FE / "admin" / "modules" / "settings" / "PlatformHealthPage.tsx"

# 允许存在的 AI 相关路由（助手/日志/模型/工具 + 用户明确要求的会话记忆页）
ALLOWED_AI_ROUTES = {
    "/admin/ai/assistant",
    "/admin/ai/logs",
    "/admin/ai/models",
    "/admin/ai/tools",
    # 2026-11-12 用户点名要求：按截图实现「AI 会话记忆」列表 + 详情页，
    # 数据来自 ai_conversations/ai_messages（真实对话落库），不是又一个"AI 玩法"页面。
    "/admin/ai/memory",
}


def _read(p: Path) -> str:
    return p.read_text(encoding="utf-8", errors="replace")


def test_no_new_ai_page_routes():
    """M1：不得为 AI 新增独立页面/菜单（只允许白名单内的页面）。"""
    assert REGISTRY.is_file(), f"未找到 {REGISTRY}"
    routes = set(re.findall(r"'(/admin/ai/[a-zA-Z0-9/:_-]+)'", _read(REGISTRY)))
    extra = routes - ALLOWED_AI_ROUTES
    assert not extra, f"新增了 AI 独立页面（跑偏）：{sorted(extra)}"


def test_health_page_keeps_existing_theme():
    """红线：巡检页不得换皮肤（深色画布 / 自定义主题覆盖）。"""
    src = _read(HEALTH_PAGE)
    dark_canvas = ("#0B0F17", "#0b0f17", "#111827", "#111827".lower())
    hit = [c for c in dark_canvas if c in src]
    assert not hit, f"巡检页出现深色画布色值（换皮肤）：{hit}"
    assert "ConfigProvider" not in src, "巡检页出现自定义主题覆盖（ConfigProvider）"


def test_single_health_query_entry():
    """禁止第二套实现：巡检接口只允许「巡检页」与「共用 hook」两处 UI 消费。

    `useHealthOverview` 是仪表盘/顶栏共用的正规消费方（读历史/台账 + 显式巡检），
    不是重复实现；除这两处外出现第三处即视为跑偏。

    唯一例外（2026-11-11 起）：`agent/plugins/health/HealthPlugin.ts` 是**只读工具**，
    把同一份巡检结果交给智能体（GET 预览态、不写历史、不复刻任何计算逻辑）；
    它属于"工具面"而不是"第二个 UI 实现"，故显式列入白名单；其单测也一并列入。
    """
    allowed = {
        "admin/modules/settings/PlatformHealthPage.tsx",
        "admin/core/hooks/useHealthOverview.ts",
        "agent/plugins/health/HealthPlugin.ts",
        "agent/__tests__/health.plugin.test.ts",
    }
    hits = []
    for p in FE.rglob("*"):
        if p.suffix not in (".ts", ".tsx") or not p.is_file():
            continue
        try:
            txt = _read(p)
        except Exception:
            continue
        if "/system/health/checks" in txt:
            hits.append(p.relative_to(FE).as_posix())
    extra = set(hits) - allowed
    assert not extra, f"巡检接口出现白名单外的调用方（可能第二套实现）：{sorted(extra)}"


def test_shared_health_hook_never_forces_full_scan():
    """M3：共用 hook 的显式巡检也不得默认触发全量扫描。"""
    hook = FE / "admin" / "core" / "hooks" / "useHealthOverview.ts"
    src = _read(hook)
    assert "full: true" not in src and "full=true" not in src, "共用 hook 默认开启全量扫描（跑偏）"
    assert "deep: false" in src or "deep=false" in src, "共用 hook 不应默认深度/全量"


def test_full_scan_default_off():
    """M3：全量扫描默认必须关闭（不显式 full_scan 时不得包含全量项）。"""
    import asyncio

    from app.services import platform_health as ph

    rep = asyncio.run(ph.run_checks(deep=False, persist=False))
    assert rep["full_scan"] is False
    full = {c["name"] for c in ph._CHECKS.values() if c.get("full_scan")}
    assert not (set(rep["checks_run"]) & full)
