# -*- coding: utf-8 -*-
"""渲染进程内存巡检（renderer_memory）：把"页面堆已经涨到危险区"变成可巡检事实"""
import os
import sqlite3
import sys
from datetime import datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.services import page_heartbeat as ph
from app.services.health_plugins import renderer_memory as rm


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db = tmp_path / "hb.db"
    sqlite3.connect(db).close()
    monkeypatch.setattr(ph, "DB", db)
    monkeypatch.setattr(ph, "_inited", False)
    assert ph.init()
    return db


def _insert(db, sid, route, heap, minutes_ago=1, probe=0):
    c = sqlite3.connect(db)
    try:
        ts = (datetime.now() - timedelta(minutes=minutes_ago)).strftime("%Y-%m-%d %H:%M:%S")
        c.execute(
            "INSERT INTO page_sessions(session_id,route,user_id,ua,started_at,last_seen,clean_exit,is_probe,heap_mb,visibility,gl_ctx)"
            " VALUES(?,?,?,?,?,?,0,?,?,'visible',1)",
            (sid, route, "admin", "UA", ts, ts, probe, heap),
        )
        c.commit()
    finally:
        c.close()


def test_no_issue_for_small_heap(temp_db):
    _insert(temp_db, "s1", "/admin", 190)
    assert rm.check_renderer_memory(type("Ctx", (), {})()) == []


def test_medium_for_huge_heap(temp_db):
    _insert(temp_db, "s2", "/admin/scene-composer", 1654)
    issues = rm.check_renderer_memory(type("Ctx", (), {})())
    assert issues and issues[0]["kind"] == "renderer_heap_high"
    assert issues[0]["severity"] == "medium"
    assert "RESULT_CODE_KILLED" in issues[0]["detail"]


def test_low_for_mid_heap(temp_db):
    _insert(temp_db, "s3", "/admin/spatial-composer", 900)
    issues = rm.check_renderer_memory(type("Ctx", (), {})())
    assert issues and issues[0]["severity"] == "low"


def test_probe_rows_ignored(temp_db):
    _insert(temp_db, "p1", "/admin/scene-composer", 2400, probe=1)
    assert rm.check_renderer_memory(type("Ctx", (), {})()) == []


def test_old_rows_ignored(temp_db):
    _insert(temp_db, "old", "/admin/scene-composer", 2400, minutes_ago=60 * 30)
    assert rm.check_renderer_memory(type("Ctx", (), {})()) == []
