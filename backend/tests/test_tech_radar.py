# -*- coding: utf-8 -*-
"""技术雷达单测（不联网）

覆盖：
  · 仓库入库/分类标签/星标过滤
  · 依赖库本地版本 vs 上游 release → 是否"有更新"
  · 30 分钟缓存直接复用（不发起任何网络请求）
  · stats 分类计数
"""
import sqlite3
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.services import tech_radar as tr


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db = tmp_path / "radar.db"
    sqlite3.connect(db).close()
    monkeypatch.setattr(tr, "DB", db)
    monkeypatch.setattr(tr, "_inited", False)
    assert tr.init()
    return db


def _item(full_name="a/b", stars=12000, desc="demo", avatar="", pushed="2026-11-01T00:00:00Z"):
    owner, name = full_name.split("/")
    return {
        "full_name": full_name, "owner": {"login": owner, "avatar_url": avatar},
        "description": desc, "stargazers_count": stars, "forks_count": 1, "language": "TypeScript",
        "topics": ["3d"], "html_url": f"https://github.com/{full_name}", "homepage": "",
        "license": {"spdx_id": "MIT"}, "pushed_at": pushed,
    }


def test_upsert_and_category_filter(temp_db):
    c = tr._conn()
    try:
        tr._upsert_repo(c, _item("img/a", 21000), category="image3d")
        tr._upsert_repo(c, _item("gs/b", 15000), category="gaussian")
        c.commit()
    finally:
        c.close()

    assert len(tr.list_repos()) == 2
    assert [r["repo_full_name"] for r in tr.list_repos(category="image3d")] == ["img/a"]
    assert tr.list_repos(category="nerf") == []
    # 星标门槛过滤
    assert [r["repo_full_name"] for r in tr.list_repos(min_stars=20000)] == ["img/a"]


def test_dependency_has_update_flag(temp_db):
    c = tr._conn()
    try:
        tr._upsert_repo(c, _item("playcanvas/engine", 17000), category="dependencies",
                        is_dependency=True, local_version="2.18.0", latest_release="v2.24.0",
                        release_url="https://github.com/playcanvas/engine/releases/tag/v2.24.0")
        tr._upsert_repo(c, _item("mrdoob/three.js", 118000), category="dependencies",
                        is_dependency=True, local_version="0.180.0", latest_release="v0.180.0")
        c.commit()
    finally:
        c.close()

    rows = {r["repo_full_name"]: r for r in tr.list_repos(category="dependencies")}
    assert rows["playcanvas/engine"]["is_dependency"] is True
    assert rows["playcanvas/engine"]["has_update"] is True
    assert rows["mrdoob/three.js"]["has_update"] is False   # 版本一致 → 无更新


def test_refresh_uses_cache_without_network(temp_db, monkeypatch):
    c = tr._conn()
    try:
        tr._set_meta(c, "last_refresh_at", tr._now())
        c.commit()
    finally:
        c.close()

    def _boom(*_a, **_k):
        raise AssertionError("缓存期内不应发起网络请求")

    monkeypatch.setattr(tr, "_get_json", _boom)
    out = tr.refresh(force=False)
    assert out.get("skipped") is True


def test_stats_counts(temp_db):
    c = tr._conn()
    try:
        tr._upsert_repo(c, _item("x/y", 10001), category="image3d")
        c.commit()
    finally:
        c.close()
    st = tr.stats()
    assert st["total"] >= 1
    assert any(x["key"] == "image3d" for x in st["categories"])
