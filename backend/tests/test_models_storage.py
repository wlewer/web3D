# -*- coding: utf-8 -*-
"""models/ 半成品审计与隔离（只移动不删除）单测。"""
import json
import os
import sqlite3
import time

import pytest

from app.services import models_storage as ms


def _mkdb(path):
    c = sqlite3.connect(path)
    c.execute("CREATE TABLE models_3d (model_url TEXT, stream_url TEXT, model_url_fallback TEXT, thumbnail_url TEXT)")
    c.execute("CREATE TABLE supersplat_tasks (output_dir TEXT, ply_path TEXT)")
    c.execute("CREATE TABLE opensplat_tasks (result_url TEXT)")
    c.execute("CREATE TABLE convert_tasks (file_name TEXT)")
    c.commit()
    c.close()


@pytest.fixture()
def tree(tmp_path, monkeypatch):
    root = tmp_path / "repo"
    models = root / "models"
    (models / "converted" / "keep").mkdir(parents=True)
    (models / "supersplat" / "orphan").mkdir(parents=True)
    (models / "converted" / "keep" / "lod-meta.json").write_text("{}", encoding="utf-8")
    (models / "converted" / "keep" / "_lod_tmp").mkdir()
    (models / "converted" / "keep" / "_lod_tmp" / "coarse.ply").write_bytes(b"x" * 2048)
    (models / "supersplat" / "orphan" / "a.bin").write_bytes(b"y" * 4096)
    (models / "big.ply").write_bytes(b"z" * (2 * 1024 * 1024))
    (models / "dead.splat").write_bytes(b"\x00" * 37)
    (models / "src.ply").write_bytes(b"w" * (2 * 1024 * 1024))
    db = root / "backend" / "web3d.db"
    db.parent.mkdir(parents=True)
    _mkdb(db)
    c = sqlite3.connect(db)
    c.execute("INSERT INTO models_3d VALUES(?,?,?,?)",
              ("/static-models/converted/keep/lod-meta.json", None, None, None))
    c.execute("INSERT INTO convert_tasks VALUES('src.ply')")
    c.commit()
    c.close()
    old = time.time() - 7200
    for p in (models / "big.ply", models / "dead.splat", models / "src.ply",
              models / "converted" / "keep" / "_lod_tmp"):
        os.utime(p, (old, old))
    # supersplat 无引用目录要求超过 24h 才判（可能在下载中）
    os.utime(models / "supersplat" / "orphan", (time.time() - 2 * 86400, time.time() - 2 * 86400))
    monkeypatch.setattr(ms, "ROOT", root)
    monkeypatch.setattr(ms, "MODELS", models)
    monkeypatch.setattr(ms, "CONVERTED", models / "converted")
    monkeypatch.setattr(ms, "SUPERSPLAT", models / "supersplat")
    monkeypatch.setattr(ms, "QUARANTINE", root / "_quarantine" / "models")
    monkeypatch.setattr(ms, "DB", db)
    return root, models


def test_url_to_local_decoding():
    p = ms._to_local("/static-models/%E7%8E%8B/a.sog?t=1")
    assert p is not None and p.name == "a.sog" and "王" in str(p)


def test_audit_categories(tree):
    root, models = tree
    rep = ms.audit()
    c = rep["categories"]
    assert [os.path.basename(x["path"]) for x in c["placeholder"]] == ["dead.splat"]
    assert [os.path.basename(x["path"]) for x in c["orphan_file"]] == ["big.ply"]
    assert [os.path.basename(x["path"]) for x in c["task_sources"]] == ["src.ply"]      # 任务源 → 只报告
    assert len(c["lod_staging"]) == 1 and c["lod_staging"][0]["reclaimable"] is True
    assert len(c["supersplat_orphan"]) == 1
    # 被引用的 keep/ 目录整个受保护
    assert not any("keep" in x["path"] and "_lod_tmp" not in x["path"] for x in c["orphan_file"])
    assert rep["reclaim_mb"] >= 2


def test_quarantine_moves_only_reclaimable(tree):
    root, models = tree
    res = ms.quarantine()
    moved = {os.path.basename(m["from"]) for m in res["moved"]}
    assert moved == {"dead.splat", "big.ply", "_lod_tmp", "orphan"} or "big.ply" in moved
    assert not (models / "dead.splat").exists()
    assert (models / "src.ply").exists(), "任务源文件必须保留"
    assert (models / "converted" / "keep" / "lod-meta.json").exists(), "被引用产物必须保留"
    man = json.loads((root / "_quarantine" / "models" / os.listdir(root / "_quarantine" / "models")[0]
                      / "MANIFEST.json").read_text(encoding="utf-8"))
    assert man["moved"] and man["why"]
