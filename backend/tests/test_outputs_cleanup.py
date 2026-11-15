# -*- coding: utf-8 -*-
"""临时产物清理单测（不发网络、不碰真实 outputs）"""
import os
import sqlite3
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.services import outputs_cleanup as oc


@pytest.fixture()
def temp_env(tmp_path, monkeypatch):
    root = tmp_path / "outputs"
    root.mkdir()
    db = tmp_path / "clean.db"
    sqlite3.connect(db).close()
    monkeypatch.setattr(oc, "OUTPUTS_ROOT", root)
    monkeypatch.setattr(oc, "DB", db)
    monkeypatch.setattr(oc, "_inited", False)
    oc._cache.update(ts=0, data=None)
    assert oc.init()
    return root


def _mk(path: Path, size: int, age_days: float):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"x" * size)
    t = time.time() - age_days * 86400
    os.utime(path, (t, t))


def test_scan_buckets_and_reclaimable(temp_env):
    _mk(temp_env / "a" / "old.bin", 100, 10)      # 10 天前
    _mk(temp_env / "a" / "new.bin", 50, 0.2)      # 5 小时前
    _mk(temp_env / "b" / "mid.bin", 30, 2)        # 2 天前
    s = oc.scan(force=True)
    assert s["exists"] and s["total_files"] == 3 and s["total_bytes"] == 180
    assert s["reclaimable_files"] == 1 and s["reclaimable_bytes"] == 100
    labels = {b["label"]: b for b in s["buckets"]}
    assert labels["1天内"]["files"] == 1
    assert labels["1-7天"]["files"] == 1
    assert labels["7-15天"]["files"] == 1
    assert [t["name"] for t in s["top"]] == ["a", "b"]


def test_cleanup_dry_run_then_real(temp_env):
    old = temp_env / "a" / "old.bin"
    new = temp_env / "a" / "new.bin"
    _mk(old, 100, 10)
    _mk(new, 50, 0.2)

    dry = oc.cleanup(dry_run=True, retention_days=7)
    assert dry["dry_run"] is True and dry["deleted_files"] == 1 and dry["freed_bytes"] == 100
    assert old.exists() and new.exists()          # 预览不删

    real = oc.cleanup(dry_run=False, retention_days=7)
    assert real["deleted_files"] == 1
    assert not old.exists() and new.exists()
    st = oc.get_settings()
    assert st["last_run_at"] and st["last_result"]["deleted_files"] == 1


def test_retention_validation(temp_env):
    with pytest.raises(ValueError):
        oc.cleanup(dry_run=True, retention_days=0)
    with pytest.raises(ValueError):
        oc.update_settings(retention_days=91)
    with pytest.raises(ValueError):
        oc.update_settings(warn_gb=20, critical_gb=10)


def test_settings_roundtrip(temp_env):
    st = oc.update_settings(enabled=False, retention_days=15, warn_gb=5, critical_gb=8)
    assert st["enabled"] is False and st["retention_days"] == 15
    assert oc.get_settings()["retention_days"] == 15


def test_run_auto_skips_below_warn(temp_env):
    _mk(temp_env / "a" / "old.bin", 10, 10)
    oc.update_settings(enabled=True, warn_gb=100, critical_gb=200)
    assert oc.run_auto() is None          # 未超告警阈值：不清理、不打扰


def test_run_auto_runs_above_warn(temp_env):
    old = temp_env / "a" / "old.bin"
    _mk(old, 10, 10)
    oc.update_settings(enabled=True, warn_gb=0, critical_gb=0, retention_days=7)
    res = oc.run_auto()
    assert res and res["deleted_files"] == 1
    assert not old.exists()


def test_health_plugin_reports_above_warn(temp_env, monkeypatch):
    from app.services.health_plugins import outputs_storage as plugin
    from app.services import temp_cleanup as tc

    fake = {"total_bytes": 12 * 1024 ** 3, "total_files": 10, "reclaimable_bytes": 6 * 1024 ** 3,
            "targets": [{"label": "运行产物 outputs", "bytes": 8 * 1024 ** 3},
                        {"label": "本地工作区 .work", "bytes": 4 * 1024 ** 3}],
            "protected": []}
    monkeypatch.setattr(tc, "scan", lambda *a, **k: fake)
    monkeypatch.setattr(tc, "get_settings", lambda: {"enabled": True, "retention_days": 7,
                                                     "warn_gb": 10, "critical_gb": 30})
    issues = plugin.check_outputs_storage(type("Ctx", (), {})())
    assert len(issues) == 1 and issues[0]["kind"] == "outputs_too_large"
    assert issues[0]["severity"] == "medium"


def test_missing_root_is_safe(temp_env, monkeypatch):
    monkeypatch.setattr(oc, "OUTPUTS_ROOT", temp_env / "nope")
    oc._cache.update(ts=0, data=None)
    s = oc.scan(force=True)
    assert s["exists"] is False and s["total_files"] == 0
    r = oc.cleanup(dry_run=False, retention_days=7)
    assert r["ok"] and r["deleted_files"] == 0
