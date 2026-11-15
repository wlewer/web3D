# -*- coding: utf-8 -*-
"""overlay_contract 巡检插件单测（2026-11-07 M6）

★ 为什么必须测「能报警」：一个永远返回空列表的巡检 = 绿灯永远亮着，
  比没有巡检更糟（会让人误以为契约被守住了）。这里用 monkeypatch 造漂移，
  断言它真的抛出 medium 级别的 issue。
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from app.services.health_plugins import overlay_contract as m


def test_current_repo_is_clean():
    """当前仓库三处名单一致 → 不报（同时证明抠取真的拿到了 8 个 kind，而不是空解析）"""
    be = m._backend_kinds()
    fe = m._frontend_kinds()
    assert len(be) == 8, be
    assert be == fe, (be, fe)
    assert m.check_overlay_contract(None) == []


def test_detects_backend_frontend_drift(monkeypatch):
    monkeypatch.setattr(m, "_backend_kinds", lambda: ["gauge", "pie-chart", "sop", "reminder", "alert", "text", "entity", "table", "kpi"])
    issues = m.check_overlay_contract(None)
    assert issues, "名单不一致必须报"
    assert issues[0]["kind"] == "overlay_card_kind_drift"
    assert issues[0]["severity"] == "medium"
    assert "pie-chart" in issues[0]["detail"]


def test_detects_registry_missing(monkeypatch, tmp_path):
    """注册表里缺某个 kind（比如被改成宽松 Record 手写漏了）→ 单独报"""
    fake = tmp_path / "cardRegistry.tsx"
    fake.write_text("const CARD_REGISTRY = { gauge: 1, sop: 1 };", encoding="utf-8")   # 只提到 2 个
    monkeypatch.setattr(m, "_REGISTRY_TSX", fake)
    issues = m.check_overlay_contract(None)
    kinds = [i["kind"] for i in issues]
    assert "overlay_card_registry_missing" in kinds, issues
    detail = next(i["detail"] for i in issues if i["kind"] == "overlay_card_registry_missing")
    assert "table" in detail and "kpi" in detail


def test_unreadable_sources_do_not_raise(monkeypatch, tmp_path):
    """源码取不到时宁可漏报也不误报/不抛异常（巡检本身不能把平台搞挂）"""
    monkeypatch.setattr(m, "_TYPES_TS", tmp_path / "nope.ts")
    monkeypatch.setattr(m, "_REGISTRY_TSX", tmp_path / "nope.tsx")
    assert m.check_overlay_contract(None) == []
