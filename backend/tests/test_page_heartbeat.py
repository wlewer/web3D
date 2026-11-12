# -*- coding: utf-8 -*-
"""页面心跳 / 疑似崩溃检测 / 巡检插件 单测"""
import os
import sqlite3
import sys
import time
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.services import page_heartbeat as ph
from app.services.health_plugins import page_crash as plugin


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db = tmp_path / "hb.db"
    sqlite3.connect(db).close()
    monkeypatch.setattr(ph, "DB", db)
    monkeypatch.setattr(ph, "_inited", False)
    assert ph.init()
    return db


def _age(session_id: str, seconds: int, db):
    """把 last_seen 改成 N 秒前（模拟心跳中断）"""
    c = sqlite3.connect(db)
    try:
        ts = datetime.fromtimestamp(time.time() - seconds).strftime("%Y-%m-%d %H:%M:%S")
        c.execute("UPDATE page_sessions SET last_seen=? WHERE session_id=?", (ts, session_id))
        c.commit()
    finally:
        c.close()


def test_beat_and_leave(temp_db):
    assert ph.beat("s1", "/admin/templates", "admin", "UA")
    assert ph.beat("s1", "/admin/models", "admin", "UA")      # 路由更新
    _age("s1", 5, temp_db)
    rows = ph.suspects(min_age_seconds=1)
    assert len(rows) == 1 and rows[0]["route"] == "/admin/models"
    assert ph.leave("s1")
    assert ph.suspects(min_age_seconds=1) == []              # 正常离开不算崩溃


def test_suspects_respects_age_window(temp_db):
    ph.beat("s2", "/admin/templates", "admin")
    _age("s2", 10, temp_db)
    assert ph.suspects(min_age_seconds=180) == []            # 10s 前的心跳不算崩溃
    _age("s2", 600, temp_db)
    rows = ph.suspects(min_age_seconds=180, within_hours=24)
    assert len(rows) == 1


def test_claim_marks_reported(temp_db):
    ph.beat("s4", "/admin/templates", "admin")
    _age("s4", 600, temp_db)
    rows = ph.suspects(min_age_seconds=180, claim=True)
    assert len(rows) == 1
    assert ph.suspects(min_age_seconds=180) == []      # 已上报，不再重复
    import sqlite3
    c = sqlite3.connect(temp_db)
    try:
        assert c.execute("SELECT clean_exit FROM page_sessions WHERE session_id='s4'").fetchone()[0] == 2
    finally:
        c.close()


def test_suspects_ignores_old_sessions(temp_db):
    ph.beat("s3", "/admin/templates", "admin")
    _age("s3", 30 * 3600, temp_db)                            # 30 小时前：超出 24h 窗口
    assert ph.suspects(min_age_seconds=180, within_hours=24) == []


def test_plugin_reports_suspects(temp_db, monkeypatch):
    fake = [{"session_id": "s9", "route": "/admin/templates", "user_id": "admin",
             "ua": "Chrome/142", "last_seen": "2026-11-12 09:00:00", "clean_exit": 0}]
    monkeypatch.setattr(ph, "suspects", lambda **k: fake)
    issues = plugin.check_page_crash(type("Ctx", (), {})())
    assert len(issues) == 1 and issues[0]["kind"] == "page_crashed"
    assert "RESULT_CODE_KILLED" in issues[0]["detail"]
