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


def test_reveal_path_security_boundary(temp_db, tmp_path, monkeypatch):
    """「点开定位」只能打开仓库内产物：仓库外/穿越/连目录都没有 → 一律拒绝。"""
    assert ops.reveal_path("")["ok"] is False
    assert ops.reveal_path(str(tmp_path))["ok"] is False           # 仓库外（pytest tmp）
    assert ops.reveal_path("backend/../../..")["ok"] is False       # 路径穿越
    assert ops.reveal_path("outputs/ops/no-such-dir/x.zip")["ok"] is False   # 产物与目录都不存在

    calls = []
    monkeypatch.setattr(ops.subprocess, "Popen", lambda cmd, *a, **k: calls.append(cmd))
    target = ops.ROOT / "backend" / "requirements.txt"
    r = ops.reveal_path(str(target))
    assert r["ok"] is True and r["path"] == str(target.resolve())
    assert calls and "requirements.txt" in calls[0][-1]

    # 产物已被清理 → 退一步打开所在目录（fallback=parent），不是静默失败
    fake_root = tmp_path / "repo2"
    (fake_root / "release-source").mkdir(parents=True)
    monkeypatch.setattr(ops, "ROOT", fake_root)
    r2 = ops.reveal_path("release-source/web3d-source-20200101-0000.zip")
    assert r2["ok"] is True and r2.get("fallback") == "parent"
    assert r2["path"] == str((fake_root / "release-source").resolve())
    r3 = ops.reveal_path("release-source/no-such-dir/x.zip")
    assert r3["ok"] is False


def test_job_artifacts_backfill_and_cleanup_flag(temp_db, tmp_path, monkeypatch):
    """历史作业按时间窗/日志补录产物；产物被清理后置灰（exists=false）且不重复补。"""
    src_dir = tmp_path / "release-source"
    src_dir.mkdir()
    monkeypatch.setattr(ops, "SRC_BACKUP_DIR", src_dir)
    zipf = src_dir / "web3d-source-20261112-1652.zip"
    zipf.write_bytes(b"x" * 10)
    import os as _os
    _os.utime(zipf, (1600000000, 1600000000))   # mtime 落在作业时间窗外 → 走日志兜底

    log = tmp_path / "j-9.log"
    log.write_text(f"=== 源码备份 ===\n[OK] 完成：{zipf.name}\n", encoding="utf-8")
    now = ops._now()
    c = sqlite3.connect(temp_db)
    c.execute("INSERT INTO ops_jobs(id,kind,title,status,message,log_path,created_at,finished_at)"
              " VALUES(?,?,?,?,?,?,?,?)",
              ("j-9", "pack_source", "源码备份包", "success",
               f"源码包 0.0MB / 1 文件：{zipf.name}", str(log), now, now))
    c.commit()
    c.close()

    assert ops.backfill_job_artifacts() == 1
    job = ops.list_jobs(limit=1)[0]
    assert job["files"] and job["files"][0]["exists"] is True
    assert job["files"][0]["path"] == str(zipf)

    assert ops.backfill_job_artifacts() == 0      # 幂等：已有 artifacts 不再动

    zipf.unlink()                                  # 产物被清理 → 置灰但路径仍在
    job = ops.list_jobs(limit=1)[0]
    assert job["files"][0]["exists"] is False
