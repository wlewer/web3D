# -*- coding: utf-8 -*-
"""台账语义：本轮没跑到的检查项 → 待复核（不算未处理）；再跑且仍出现 → ongoing。"""
import sqlite3

import pytest

from app.services import health_state as hs


@pytest.fixture()
def db(tmp_path, monkeypatch):
    p = tmp_path / "h.db"
    sqlite3.connect(p).close()
    monkeypatch.setattr(hs, "DB", p)
    assert hs.init()
    return p


def _rep(ts, issues, checks_run):
    return {"ts": ts, "issues": issues, "checks_run": checks_run}


def _issue(check, kind="k", subject="s", severity="high"):
    return {"check": check, "scope": "core", "kind": kind, "subject": subject,
            "severity": severity, "detail": "d"}


def test_not_run_check_becomes_unverified(db):
    hs.reconcile(_rep("2026-11-14 10:00:00", [_issue("route_shadow")], ["route_shadow"]))
    # 下一次只跑了普通检查：route_shadow 没跑 → 待复核，而不是一直"未处理"
    rep2 = _rep("2026-11-14 10:30:00", [_issue("asset_integrity", severity="medium")], ["asset_integrity"])
    s = hs.reconcile(rep2)
    assert s["unverified"] >= 1
    rows = {r["check_name"]: r for r in hs.list_states(limit=50)}
    assert rows["route_shadow"]["status"] == "unverified"
    assert hs.counts()["unverified"] >= 1


def test_rerun_reports_ongoing_and_absence_resolves(db):
    hs.reconcile(_rep("2026-11-14 10:00:00", [_issue("route_shadow")], ["route_shadow"]))
    hs.reconcile(_rep("2026-11-14 10:10:00", [_issue("asset_integrity")], ["asset_integrity"]))
    # 再跑一次 route_shadow，仍出现 → ongoing
    hs.reconcile(_rep("2026-11-14 10:20:00", [_issue("route_shadow")], ["route_shadow"]))
    st = {r["check_name"]: r["status"] for r in hs.list_states(limit=50)}
    assert st["route_shadow"] == "ongoing"
    # 再跑且不再出现 → resolved
    hs.reconcile(_rep("2026-11-14 10:30:00", [], ["route_shadow"]))
    st = {r["check_name"]: r["status"] for r in hs.list_states(limit=50)}
    assert st["route_shadow"] == "resolved"
