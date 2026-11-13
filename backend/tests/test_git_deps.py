# -*- coding: utf-8 -*-
"""提交完整性：被 import 但没入库的文件必须被扫出来（2026-11-13 vite-plugin-devlog 事故）。"""
import os

from app.services.health_plugins import git_deps as gd

ROOTS = ("src/web-frontend",)


def test_detects_untracked_local_import(tmp_path):
    (tmp_path / "src/web-frontend/scripts").mkdir(parents=True)
    (tmp_path / "src/web-frontend/src").mkdir(parents=True)
    (tmp_path / "src/web-frontend/vite.config.ts").write_text(
        "import { x } from './scripts/plugin.mjs'\n", encoding="utf-8")
    (tmp_path / "src/web-frontend/scripts/plugin.mjs").write_text("export const x = 1\n", encoding="utf-8")
    (tmp_path / "src/web-frontend/src/a.ts").write_text(
        "import { b } from './b'\n", encoding="utf-8")
    (tmp_path / "src/web-frontend/src/b.ts").write_text("export const b = 1\n", encoding="utf-8")
    tracked = {
        "src/web-frontend/vite.config.ts",
        "src/web-frontend/src/a.ts",
        "src/web-frontend/src/b.ts",
    }
    hits = gd.scan_references(tmp_path, tracked, ROOTS)
    assert [h["target"] for h in hits] == ["src/web-frontend/scripts/plugin.mjs"]
    assert hits[0]["src"] == "src/web-frontend/vite.config.ts"


def test_tracked_targets_not_reported(tmp_path):
    (tmp_path / "src/web-frontend").mkdir(parents=True)
    (tmp_path / "src/web-frontend/a.ts").write_text("import { b } from './b'\n", encoding="utf-8")
    (tmp_path / "src/web-frontend/b.ts").write_text("export const b = 1\n", encoding="utf-8")
    tracked = {"src/web-frontend/a.ts", "src/web-frontend/b.ts"}
    assert gd.scan_references(tmp_path, tracked, ROOTS) == []


def test_python_package_import_detected(tmp_path):
    (tmp_path / "backend/app/api").mkdir(parents=True)
    (tmp_path / "backend/app/api/x.py").write_text("from app.services.y import z\n", encoding="utf-8")
    (tmp_path / "backend/app/services").mkdir(parents=True)
    (tmp_path / "backend/app/services/y.py").write_text("z = 1\n", encoding="utf-8")
    tracked = {"backend/app/api/x.py"}          # y.py 未入库
    hits = gd.scan_references(tmp_path, tracked, ("backend/app",))
    assert hits and hits[0]["target"] == "backend/app/services/y.py"
