# -*- coding: utf-8 -*-
"""运维中心单测（cron 解析 / 任务 CRUD / 执行留痕 / 打包白名单 / 巡检监督）"""
import os
import sqlite3
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.services import ops_center as ops
from app.services.health_plugins import ops_jobs as plugin


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db = tmp_path / "ops.db"
    sqlite3.connect(db).close()
    monkeypatch.setattr(ops, "DB", db)
    monkeypatch.setattr(ops, "_inited", False)
    monkeypatch.setattr(ops, "OUT_DIR", tmp_path / "ops-out")
    assert ops.init()
    return db


def test_cron_next_parsing():
    assert ops.cron_next("0 3 * * *")
    assert ops.cron_next("*/30 * * * *")
    assert ops.cron_next("not a cron") is None
    assert ops.cron_next("") is None
    # */30 → 只有 0 和 30 分
    from datetime import datetime
    base = datetime(2026, 11, 12, 10, 1, 0)
    assert ops.cron_next("*/30 * * * *", base) == "2026-11-12 10:30:00"
    assert ops.cron_next("0 3 * * *", base) == "2026-11-13 03:00:00"


def test_seed_tasks_exist(temp_db):
    codes = {t["code"] for t in ops.list_tasks()}
    assert {"log_cleanup", "tech_radar", "temp_cleanup", "health_check"} <= codes
    t = next(x for x in ops.list_tasks() if x["code"] == "log_cleanup")
    assert t["next_run_at"]  # 排程已算出


def test_save_task_validates_cron(temp_db):
    bad = ops.save_task({"code": "x1", "name": "测试", "cron": "nonsense"})
    assert bad["ok"] is False and "cron" in bad["error"]
    ok = ops.save_task({"code": "x1", "name": "测试", "cron": "0 5 * * *", "handler": "log_cleanup"})
    assert ok["ok"] is True
    # 更新同名（幂等）
    up = ops.save_task({"code": "x1", "name": "测试2", "cron": "0 6 * * *", "handler": "log_cleanup"})
    assert up["ok"] and up["id"] == ok["id"]
    row = next(t for t in ops.list_tasks() if t["code"] == "x1")
    assert row["name"] == "测试2" and row["next_run_at"].endswith("06:00:00")


def test_run_task_writes_history_and_state(temp_db):
    r = ops.run_task("log_cleanup", mode="manual")
    assert r["ok"] is True and r["status"] == "success"
    runs = ops.list_runs(limit=5)
    assert runs and runs[0]["code"] == "log_cleanup" and runs[0]["status"] == "success"
    assert runs[0]["duration_ms"] is not None
    t = next(x for x in ops.list_tasks() if x["code"] == "log_cleanup")
    assert t["last_status"] == "success" and t["last_run_at"]


def test_custom_handler_not_executed_by_default(temp_db, monkeypatch):
    monkeypatch.delenv("OPS_ALLOW_CUSTOM_CODE", raising=False)
    ops.save_task({"code": "custom1", "name": "自定义", "cron": "", "handler": "print('hello')"})
    r = ops.run_task("custom1")
    assert r["status"] == "skipped"
    assert "OPS_ALLOW_CUSTOM_CODE" in (r["result"].get("note") or "")


def test_enable_disable_and_delete(temp_db):
    assert ops.set_enabled("log_cleanup", False)["ok"] is True
    assert next(x for x in ops.list_tasks() if x["code"] == "log_cleanup")["next_run_at"] is None
    assert ops.set_enabled("log_cleanup", True)["next_run_at"]
    ops.save_task({"code": "x1", "name": "待删", "cron": "", "handler": "log_cleanup"})
    assert ops.delete_task("x1")["ok"] is True
    assert not any(x["code"] == "x1" for x in ops.list_tasks())


def test_pack_rejects_unknown_kind(temp_db):
    r = ops.start_pack("rm -rf /")
    assert r["ok"] is False and "不支持" in r["error"]


def test_db_status_reports_engine(temp_db):
    st = ops.db_status()
    assert st["engine"] in ("sqlite", "postgresql")
    assert "****" not in st["url_masked"] or "@" in st["url_masked"]


# ── 巡检监督：任务失败 / 调度卡住 / 打包失败 都要能被巡检查到 ────────────────
def test_plugin_reports_failed_run(temp_db, monkeypatch):
    fake_runs = [{"code": "log_cleanup", "name": "日志保留清理", "status": "failed",
                  "started_at": "2099-01-01 00:00:00", "error": "PermissionError"}]
    monkeypatch.setattr(ops, "list_runs", lambda limit=200: fake_runs)
    monkeypatch.setattr(ops, "list_tasks", lambda: [])
    monkeypatch.setattr(ops, "list_jobs", lambda limit=50: [])
    issues = plugin.check_ops_jobs(type("Ctx", (), {})())
    assert any(i["kind"] == "ops_task_failed" for i in issues)


def test_plugin_reports_stalled_scheduler(temp_db, monkeypatch):
    fake_tasks = [{"code": "log_cleanup", "name": "日志保留清理", "enabled": 1,
                   "cron": "0 3 * * *", "next_run_at": "2000-01-01 03:00:00"}]
    monkeypatch.setattr(ops, "list_tasks", lambda: fake_tasks)
    monkeypatch.setattr(ops, "list_runs", lambda limit=200: [])
    monkeypatch.setattr(ops, "list_jobs", lambda limit=50: [])
    issues = plugin.check_ops_jobs(type("Ctx", (), {})())
    assert any(i["kind"] == "ops_scheduler_stalled" and i["severity"] == "high" for i in issues)


def test_plugin_clean_when_all_healthy(temp_db, monkeypatch):
    monkeypatch.setattr(ops, "list_tasks", lambda: [])
    monkeypatch.setattr(ops, "list_runs", lambda limit=200: [])
    monkeypatch.setattr(ops, "list_jobs", lambda limit=50: [])
    assert plugin.check_ops_jobs(type("Ctx", (), {})()) == []


def test_every_run_writes_a_log_file(temp_db, monkeypatch):
    """用户要求：每次一键触发都要留日志，出问题能定位。"""
    monkeypatch.setattr(ops, "TASK_LOG_DIR", temp_db.parent / "tasklogs")
    r = ops.run_task("log_cleanup", mode="manual")
    assert r["status"] == "success"
    run = ops.list_runs(limit=1)[0]
    assert run["log_path"], "执行记录必须带 log_path"
    from pathlib import Path as _P
    txt = _P(run["log_path"]).read_text(encoding="utf-8")
    assert "触发=manual" in txt
    assert "开始执行处理器" in txt
    assert "处理器返回" in txt
    assert "=== 结束：success" in txt
    lg = ops.run_log(run["id"])
    assert lg["ok"] is True and lg["lines"]
    # 失败也要留日志
    ops.save_task({"code": "boom", "name": "会失败", "cron": "", "handler": "not_a_handler"})
    r2 = ops.run_task("boom")
    assert r2["status"] == "skipped"      # 未绑定白名单 → 跳过但仍留日志
    run2 = ops.list_runs(limit=1)[0]
    assert run2["log_path"]
