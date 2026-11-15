# -*- coding: utf-8 -*-
"""会话区分：人工浏览器 vs 自动化探针（判据 + 落库 + 列表）。"""
import sqlite3

import pytest

from app.services import page_heartbeat as ph


@pytest.mark.parametrize("ua,probe,webdriver,expect,why", [
    ("Mozilla/5.0 Chrome/139", False, False, False, ""),
    ("Mozilla/5.0 HeadlessChrome/139", False, False, True, "HeadlessChrome"),
    ("Mozilla/5.0 Chrome/139", True, False, True, "probe"),
    ("Mozilla/5.0 Chrome/139", False, True, True, "webdriver"),
    ("Playwright/1.4", False, False, True, "playwright"),
])
def test_classify_session(ua, probe, webdriver, expect, why):
    is_probe, reason = ph.classify_session(ua, probe, webdriver)
    assert is_probe is expect
    if expect:
        assert why.lower() in reason.lower()


@pytest.fixture()
def db(tmp_path, monkeypatch):
    p = tmp_path / "hb.db"
    sqlite3.connect(p).close()
    monkeypatch.setattr(ph, "DB", p)
    monkeypatch.setattr(ph, "_inited", False)
    assert ph.init()
    return p


def test_sessions_list_splits_human_and_probe(db):
    ph.beat("s-human", "/admin/", "admin", "Mozilla/5.0 Chrome/139", heap_mb=300)
    ph.beat("s-probe", "/admin/models", "admin", "Mozilla/5.0 HeadlessChrome/139",
            probe=True, probe_reason="探针显式标记 probe=1")
    rep = ph.sessions(minutes=30)
    assert rep["human"] == 1 and rep["probe"] == 1
    kinds = {i["session_id"]: i["kind"] for i in rep["items"]}
    assert kinds == {"s-human": "human", "s-probe": "probe"}
    probe = next(i for i in rep["items"] if i["kind"] == "probe")
    assert "探针" in probe["reason"]
