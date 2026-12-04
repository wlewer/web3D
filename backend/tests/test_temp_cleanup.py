# -*- coding: utf-8 -*-
"""临时产物清理（多目录白名单 + 红线）单测"""
import os
import sqlite3
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.services import temp_cleanup as tc


@pytest.fixture()
def root(tmp_path, monkeypatch):
    db = tmp_path / "clean.db"
    sqlite3.connect(db).close()
    monkeypatch.setattr(tc, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(tc, "DB", db)
    monkeypatch.setattr(tc, "_inited", False)
    tc._cache.update(ts=0, data=None)
    assert tc.init()
    return tmp_path


def _mk(base: Path, rel: str, age_days: float, data: bytes = b"x"):
    p = base / rel
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data)
    t = time.time() - age_days * 86400
    os.utime(p, (t, t))
    return p


def test_red_lines_never_deleted(root):
    _mk(root, "outputs/old.png", 10)                 # 可删
    _mk(root, "outputs/models/sneaky.png", 10)       # models 路径 → 永不删
    _mk(root, "outputs/script.py", 10)               # 代码 → 永不删
    _mk(root, "outputs/deck.pptx", 10)               # 文档 → 永不删
    _mk(root, "outputs/archive.zip", 10)             # 压缩包 → 永不删
    _mk(root, "outputs/app.db", 10)                  # 数据库 → 永不删
    res = tc.cleanup(target="auto", dry_run=False, retention_days=7)
    assert res["deleted_files"] == 1
    assert (root / "outputs/old.png").exists() is False
    for keep in ["outputs/models/sneaky.png", "outputs/script.py", "outputs/deck.pptx",
                 "outputs/archive.zip", "outputs/app.db"]:
        assert (root / keep).exists(), keep


def test_auto_skips_manual_targets(root):
    _mk(root, "outputs/a.png", 10)
    _mk(root, "tests/data/a.png", 10)        # manual 目标
    res = tc.cleanup(target="auto", dry_run=False, retention_days=7)
    assert res["deleted_files"] == 1
    assert (root / "tests/data/a.png").exists()
    # 显式清理 manual 目标才会删
    res2 = tc.cleanup(target="tests_data", dry_run=False, retention_days=7)
    assert res2["deleted_files"] == 1
    assert not (root / "tests/data/a.png").exists()


def test_tests_data_only_images(root):
    _mk(root, "tests/data/shot.png", 10)
    _mk(root, "tests/data/probe.mjs", 10)     # 脚本 → 代码红线，不删
    _mk(root, "tests/data/fixture.json", 10)  # json 不在 include_ext → 不删
    res = tc.cleanup(target="tests_data", dry_run=False, retention_days=7)
    assert res["deleted_files"] == 1
    assert (root / "tests/data/probe.mjs").exists()
    assert (root / "tests/data/fixture.json").exists()


def test_backups_only_db_bak_and_keep_newest(root):
    _mk(root, "backups/web3d.db.bak-20260101-010101", 30)
    _mk(root, "backups/web3d.db.bak-20260102-010101", 29)   # 最新 1 份 → 保留
    _mk(root, "backups/web3d-code-20260101.zip", 30)        # 代码压缩包 → 永不删
    _mk(root, "backups/deleted_models.json", 30)            # 记录 → 不匹配前缀 → 不删
    res = tc.cleanup(target="backups_db", dry_run=False, retention_days=7)
    assert res["deleted_files"] == 1
    assert (root / "backups/web3d-code-20260101.zip").exists()
    assert (root / "backups/deleted_models.json").exists()
    assert (root / "backups/web3d.db.bak-20260102-010101").exists()


def test_backups_keep_newest_overall_even_if_within_retention(root):
    old = _mk(root, "backups/web3d.db.bak-20260101-010101", 30)
    new = _mk(root, "backups/web3d.db.bak-20260102-010101", 3)   # 3 天前：不在过期候选里
    res = tc.cleanup(target="backups_db", dry_run=False, retention_days=7)
    assert res["deleted_files"] == 1
    assert not old.exists()
    assert new.exists()          # 最新一份永远保留


def test_protected_dirs_are_scan_only(root):
    _mk(root, "models/important.bin", 100)
    _mk(root, "src/web-frontend/public/vrlab-assets/euro-living/webgpu-bundle.bin", 100)
    res = tc.cleanup(target="auto", dry_run=False, retention_days=7)
    assert res["deleted_files"] == 0
    assert (root / "models/important.bin").exists()
    assert (root / "src/web-frontend/public/vrlab-assets/euro-living/webgpu-bundle.bin").exists()


def test_run_auto_threshold(root):
    _mk(root, "outputs/old.png", 10)
    tc.update_settings(enabled=True, warn_gb=100, critical_gb=200)
    assert tc.run_auto() is None                 # 未达阈值不清理
    tc.update_settings(enabled=True, warn_gb=0, critical_gb=0, retention_days=7)
    res = tc.run_auto()
    assert res and res["deleted_files"] == 1


def test_scan_reports_targets_and_protected(root):
    _mk(root, "outputs/a.png", 10)
    _mk(root, "models/m.bin", 1)
    s = tc.scan(force=True)
    keys = {t["key"]: t for t in s["targets"]}
    assert keys["outputs"]["bytes"] >= 1 and keys["outputs"]["reclaimable_files"] == 1
    assert any(p["key"] == "models" for p in s["protected"])
    assert s["total_bytes"] >= 1


def test_scan_can_skip_protected_for_health(root):
    """健康巡检不需要红线库体积；跳过可避免大模型库把默认巡检拖到分钟级。"""
    _mk(root, "models/m.bin", 1)
    s = tc.scan(force=True, include_protected=False)
    assert s["protected"] == []
    assert s["targets"]
