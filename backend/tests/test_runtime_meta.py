"""进程自证（runtime_meta）：启动计数、非正常退出判定、只上报一次、巡检项输出."""
import sqlite3
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.services import runtime_meta as rt


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db = tmp_path / "rt.db"
    sqlite3.connect(db).close()
    monkeypatch.setattr(rt, "DB", db)
    assert rt.init()
    return db


def test_boot_count_and_clean_shutdown(temp_db):
    i1 = rt.mark_startup()
    assert i1["boot_count"] == 1 and i1["unclean"] is False
    rt.mark_clean_shutdown()
    i2 = rt.mark_startup()
    assert i2["boot_count"] == 2 and i2["unclean"] is False
    assert rt.claim_unclean_report() is None
    info = rt.info()
    assert info["boot_count"] == 2 and info["uptime_s"] >= 0


def test_unclean_exit_detected_and_reported_once(temp_db):
    rt.mark_startup()
    # 模拟崩溃：没有 mark_clean_shutdown 就再次启动
    i2 = rt.mark_startup()
    assert i2["boot_count"] == 2 and i2["unclean"] is True
    unc = rt.claim_unclean_report()
    assert unc and unc["boot_count"] == 2
    assert rt.claim_unclean_report() is None       # 只上报一次
    assert rt.info()["unclean_restart_at"]


def test_check_outputs_issues(temp_db):
    from app.services.health_plugins.backend_restart import check_backend_restart

    rt.mark_startup()
    rt.mark_startup()          # 制造非正常退出
    issues = check_backend_restart(None)  # ctx 未使用
    kinds = {i["kind"] for i in issues}
    assert "backend_started_recently" in kinds      # uptime < 10min
    assert "backend_unclean_exit" in kinds          # 上次非正常退出
    sev = {i["kind"]: i["severity"] for i in issues}
    assert sev["backend_unclean_exit"] == "medium"
    # 第二次调用：unclean 只报一次（uptime 仍 < 10min，所以只剩 started_recently）
    issues2 = check_backend_restart(None)
    assert {i["kind"] for i in issues2} == {"backend_started_recently"}


def test_claim_false_does_not_consume(temp_db):
    """预览/预热运行只展示、不消费：否则事件会被没人看的运行吃掉。"""
    rt.mark_startup()
    rt.mark_startup()          # 非正常退出
    assert rt.claim_unclean_report(claim=False) is not None
    assert rt.claim_unclean_report(claim=False) is not None   # 仍未消费
    assert rt.claim_unclean_report() is not None              # 持久化运行才消费
    assert rt.claim_unclean_report() is None
