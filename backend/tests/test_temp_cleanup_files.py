# -*- coding: utf-8 -*-
"""「可删除文件」清单与按文件清理：白名单/红线/引用判定。"""
import os
import time
from pathlib import Path

import pytest

from app.services import temp_cleanup as tc


@pytest.fixture()
def root(tmp_path, monkeypatch):
    (tmp_path / "outputs").mkdir()
    (tmp_path / "scripts").mkdir()
    (tmp_path / "models").mkdir()
    (tmp_path / "backend" / "app").mkdir(parents=True)
    (tmp_path / "docs").mkdir()
    old = time.time() - 30 * 86400
    (tmp_path / "outputs" / "old.log").write_text("x", encoding="utf-8")
    os.utime(tmp_path / "outputs" / "old.log", (old, old))
    (tmp_path / "scripts" / "_tmp_probe.mjs").write_text("// probe", encoding="utf-8")
    (tmp_path / "models" / "keep.glb").write_bytes(b"m")
    (tmp_path / "backend" / "app" / "main.py").write_text("# code", encoding="utf-8")
    monkeypatch.setattr(tc, "PROJECT_ROOT", tmp_path)
    monkeypatch.setattr(tc, "get_settings", lambda: {"retention_days": 7, "enabled": True,
                                                   "warn_gb": 10, "critical_gb": 30})
    monkeypatch.setattr(tc, "_REF_CACHE", {"ts": 0.0, "data": None})
    return tmp_path


def test_red_line_and_whitelist(root):
    assert tc._check_deletable(root / "models" / "keep.glb")          # 模型红线
    assert tc._check_deletable(root / "backend" / "app" / "main.py")  # 不在白名单
    assert tc._check_deletable(root / "outputs" / "old.log") is None  # 过期临时文件
    assert tc._check_deletable(root / "scripts" / "_tmp_probe.mjs") is None


def test_script_referenced_is_blocked(root):
    (root / "docs" / "note.md").write_text("跑一下 scripts/_tmp_probe.mjs", encoding="utf-8")
    monkeypatch_ref = tc._REF_CACHE
    monkeypatch_ref.update(ts=0.0, data=None)
    why = tc._check_deletable(root / "scripts" / "_tmp_probe.mjs")
    assert why and "被引用" in why


def test_cleanup_files_dry_run_and_batch(root):
    r = tc.cleanup_files(paths=[str(root / "outputs" / "old.log"),
                                str(root / "models" / "keep.glb")], dry_run=True)
    assert r["deleted_files"] == 1 and r["skipped_count"] == 1
    # 批量：脚本默认不参与
    (root / "outputs" / "old2.log").write_text("y", encoding="utf-8")
    old = time.time() - 30 * 86400
    os.utime(root / "outputs" / "old2.log", (old, old))
    b = tc.cleanup_files(paths=None, all_deletable=True, include_scripts=False, dry_run=True, mode="all")
    assert b["deleted_files"] >= 1
