# -*- coding: utf-8 -*-
"""根目录白名单（防再次把一次性文件堆到根目录）。"""
import json
import os

from app.services.health_plugins import root_hygiene as rh


def test_allowlist_covers_entry_points():
    for need in ("README.md", "package.json", "package-lock.json", "vitest.config.ts",
                 "启动本地开发.bat", "停止系统.bat", "重启系统.bat", "build-offline.bat",
                 "deploy.bat", "deploy.sh", ".gitignore", ".env.example"):
        assert need in rh.ROOT_ALLOW_FILES, f"白名单缺入口文件：{need}"
    for need in ("backend", "src", "mobile-apps", "services", "scripts", "tests", "docs",
                 "models", "previews", "outputs", "logs", "backups", "_quarantine"):
        assert need in rh.ROOT_ALLOW_DIRS, f"白名单缺目录：{need}"


def test_scan_flags_junk_ignores_hidden_and_allowlist(tmp_path, monkeypatch):
    (tmp_path / "README.md").write_text("x", encoding="utf-8")
    (tmp_path / "backend").mkdir()
    (tmp_path / ".cache").mkdir()
    (tmp_path / "junk.json").write_text("{}", encoding="utf-8")
    (tmp_path / "_probe.mjs").write_text("//", encoding="utf-8")
    (tmp_path / "vendors").mkdir()
    (tmp_path / "vendors" / "a.js").write_text("x", encoding="utf-8")
    monkeypatch.setattr(rh, "ROOT", tmp_path)
    monkeypatch.setattr(rh, "QUARANTINE", tmp_path / "_quarantine" / "root")
    rep = rh.scan_root()
    names = {i["name"] for i in rep["files"]}
    assert {"junk.json", "_probe.mjs"} <= names
    assert "README.md" not in names
    assert rep["dirs"] == []
    assert [i["name"] for i in rep["legacy"]] == ["vendors"]


def test_quarantine_moves_files_only(tmp_path, monkeypatch):
    (tmp_path / "README.md").write_text("x", encoding="utf-8")
    (tmp_path / "junk.json").write_text("{}", encoding="utf-8")
    (tmp_path / "vendors").mkdir()
    monkeypatch.setattr(rh, "ROOT", tmp_path)
    qroot = tmp_path / "_quarantine" / "root"
    monkeypatch.setattr(rh, "QUARANTINE", qroot)
    rep = rh.scan_root()
    ok, act = rh._quarantine_files(rep["files"])
    assert ok and "已隔离 1 个" in act
    assert not (tmp_path / "junk.json").exists()
    assert (tmp_path / "README.md").exists() and (tmp_path / "vendors").exists()
    d = qroot / os.listdir(qroot)[0]
    man = json.loads((d / "MANIFEST.json").read_text(encoding="utf-8"))
    assert man["moved"][0]["name"] == "junk.json"
