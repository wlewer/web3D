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


# ── 2026-11-12 崩溃取证：探针不再误报 + 记录堆/可见性 ────────────────────────
def test_probe_sessions_are_excluded(temp_db):
    """自动化探针（Playwright 关闭时不发 pagehide）不能算"用户页面崩溃"，否则天天误报。"""
    ph.beat("probe1", "/admin", "admin", "UA", probe=True)
    ph.beat("headless1", "/admin", "admin", "HeadlessChrome/157.0.0.0")
    ph.beat("real1", "/admin", "admin", "Mozilla/5.0 Chrome/157.0.0.0")
    for sid in ("probe1", "headless1", "real1"):
        _age(sid, 600, temp_db)
    rows = ph.suspects(min_age_seconds=180)
    assert [r["session_id"] for r in rows] == ["real1"]


def test_beat_records_crash_context(temp_db):
    """心跳带堆大小/可见性/canvas 数：崩溃后能判断是"页面吃爆内存"还是"被外部杀掉"。"""
    ph.beat("s5", "/admin", "admin", "UA", heap_mb=187.5, visibility="hidden", gl_ctx=2)
    c = sqlite3.connect(temp_db)
    try:
        c.row_factory = sqlite3.Row
        row = dict(c.execute("SELECT * FROM page_sessions WHERE session_id='s5'").fetchone())
    finally:
        c.close()
    assert abs(row["heap_mb"] - 187.5) < 0.01
    assert row["visibility"] == "hidden"
    assert row["gl_ctx"] == 2 and row["is_probe"] == 0


def test_plugin_clue_for_background_tab(temp_db, monkeypatch):
    fake = [{"session_id": "s10", "route": "/admin", "user_id": "admin", "ua": "Chrome/157",
             "last_seen": "2026-11-12 09:30:45", "clean_exit": 0,
             "heap_mb": 190, "visibility": "hidden"}]
    monkeypatch.setattr(ph, "suspects", lambda **k: fake)
    issue = plugin.check_page_crash(type("Ctx", (), {})())[0]
    assert "后台标签" in issue["detail"]


def test_gpu_tdr_plugin_reports_driver_reset(monkeypatch):
    """显卡驱动重置（Display 4101）→ 报出来：这是 RESULT_CODE_KILLED 的硬件层原因。"""
    from app.services.health_plugins import gpu_tdr as gp
    assert gp._events(24) is not None      # 非 Windows 返回 []，不抛异常
    monkeypatch.setattr(gp, "_events", lambda h: ([{"t": "2026-11-12 09:00:00", "id": 4101, "m": "igfxn stopped"}]
                                                 if h <= 24 else [{"t": "x", "id": 4101, "m": "y"}] * 3))
    issue = gp.check_gpu_tdr(type("Ctx", (), {})())[0]
    assert issue["kind"] == "gpu_tdr" and issue["severity"] == "medium"
    assert "驱动重置" in issue["detail"]

    monkeypatch.setattr(gp, "_events", lambda h: [{"t": "2026-11-12 09:00:00", "id": 4101, "m": "x"}] * 3)
    assert gp.check_gpu_tdr(type("Ctx", (), {})())[0]["severity"] == "high"


def test_gpu_tdr_silent_when_no_events(monkeypatch):
    from app.services.health_plugins import gpu_tdr as gp
    monkeypatch.setattr(gp, "_events", lambda h: [])
    assert gp.check_gpu_tdr(type("Ctx", (), {})()) == []
