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


# ── 抓取节奏（2026-11-12 用户诉求：不能时刻抓，避免被 GitHub 限流）───────────
def _set(c, k, v):
    tr._set_meta(c, k, v)
    c.commit()


def _future(minutes: int) -> str:
    from datetime import datetime, timedelta
    return (datetime.now() + timedelta(minutes=minutes)).strftime("%Y-%m-%d %H:%M:%S")


def _ago(minutes: int) -> str:
    from datetime import datetime, timedelta
    return (datetime.now() - timedelta(minutes=minutes)).strftime("%Y-%m-%d %H:%M:%S")


def test_stats_exposes_refresh_cadence(temp_db):
    st = tr.stats()
    assert st["refresh_days"] == tr.REFRESH_DAYS == 3
    assert st["cache_minutes"] == 3 * 24 * 60
    assert st["manual_cooldown_min"] == tr.MANUAL_COOLDOWN_MIN == 30


def test_refresh_skips_within_three_days_without_network(temp_db, monkeypatch):
    """3 天内（非 force）只复用缓存，一次网络请求都不发。"""
    c = tr._conn()
    try:
        _set(c, "last_refresh_at", _ago(60 * 24))   # 1 天前
    finally:
        c.close()

    def _boom(*_a, **_k):
        raise AssertionError("3 天缓存期内不应发起网络请求")

    monkeypatch.setattr(tr, "_get_json", _boom)
    out = tr.refresh(force=False)
    assert out["skipped"] is True
    assert "3 天" in out["hint"]


def test_manual_refresh_cooldown(temp_db, monkeypatch):
    """force=True 也要受 30 分钟手动冷却约束（防连点打光配额）。"""
    c = tr._conn()
    try:
        _set(c, "last_refresh_at", _ago(60 * 24 * 10))  # 缓存已过期
        _set(c, "last_attempt_at", _ago(5))            # 5 分钟前刚刷过
    finally:
        c.close()

    def _boom(*_a, **_k):
        raise AssertionError("冷却期内不应发起网络请求")

    monkeypatch.setattr(tr, "_get_json", _boom)
    out = tr.refresh(force=True)
    assert out["skipped"] is True and out["reason"] == "cooldown"
    assert out["cooldown_until"]
    assert tr.stats()["cooldown_until"] == out["cooldown_until"]


def test_403_sets_backoff_and_blocks_next_refresh(temp_db, monkeypatch):
    """被 GitHub 403 限流 → 按 Retry-After 精确退避；之后任何刷新都不再发请求。"""
    monkeypatch.setattr(tr.time, "sleep", lambda *_a, **_k: None)
    monkeypatch.setattr(tr, "_github_quota", lambda *a, **k: _quota())

    calls = {"n": 0}

    def _forbidden(*_a, **_k):
        calls["n"] += 1
        raise tr._HttpError(403, "API rate limit exceeded", {"Retry-After": "120"})

    monkeypatch.setattr(tr, "_get_json", _forbidden)
    out = tr.refresh(force=True)
    assert out["rate_limited"] is True
    st = tr.stats()
    assert st["rate_limited"] is True
    assert st["rate_limited_until"]
    # 精确退避：Retry-After=120s，而不是拍脑袋 60 分钟
    from datetime import datetime
    left = (datetime.strptime(st["rate_limited_until"], "%Y-%m-%d %H:%M:%S") - datetime.now()).total_seconds()
    assert 60 <= left <= 130, left

    # 退避期内：即使 force 也直接跳过，且不再发任何请求
    before = calls["n"]
    out2 = tr.refresh(force=True)
    assert out2["skipped"] is True and out2["reason"] == "rate_limited"
    assert calls["n"] == before


def test_backoff_expired_allows_refresh(temp_db, monkeypatch):
    """退避期已过（rate_limited_until 在过去）且配额充足 → 允许再次尝试。"""
    c = tr._conn()
    try:
        _set(c, "rate_limited_until", _ago(5))
        _set(c, "last_refresh_at", _ago(60 * 24 * 10))
        _set(c, "last_attempt_at", _ago(60 * 24 * 10))
    finally:
        c.close()

    monkeypatch.setattr(tr.time, "sleep", lambda *_a, **_k: None)
    monkeypatch.setattr(tr, "_github_quota", lambda *a, **k: _quota())
    monkeypatch.setattr(tr, "_get_json", lambda *_a, **_k: ({"items": []}, {}, 200))
    out = tr.refresh(force=True)
    assert not out.get("skipped")


# ── 不被限流：并发闸 + 配额预检（2026-11-12 追加）────────────────────────────
def _quota(search_remaining=9, core_remaining=5000):
    from datetime import datetime, timedelta
    reset = int((datetime.now() + timedelta(minutes=10)).timestamp())
    return {"ok": True,
            "search": {"limit": 10, "remaining": search_remaining, "reset": reset},
            "core": {"limit": 60, "remaining": core_remaining, "reset": reset}}


def _expire_cache(force_ok=True):
    """让 ①②③ 三道闸都放行（缓存过期 + 不在冷却/退避期）。"""
    c = tr._conn()
    try:
        _set(c, "last_refresh_at", _ago(60 * 24 * 10))
        _set(c, "last_attempt_at", _ago(60 * 24 * 10))
        _set(c, "rate_limited_until", "")
    finally:
        c.close()
    return force_ok


def test_quota_preflight_skips_without_network(temp_db, monkeypatch):
    """搜索配额不够本轮所需（7 条）→ 直接跳过并等到 reset，一个请求都不发（避免吃 403）。"""
    _expire_cache()
    monkeypatch.setattr(tr, "_github_quota", lambda *a, **k: _quota(search_remaining=3))

    def _boom(*_a, **_k):
        raise AssertionError("配额不足时不应发起任何 GitHub 请求")

    monkeypatch.setattr(tr, "_get_json", _boom)
    out = tr.refresh(force=True)
    assert out["skipped"] is True and out["reason"] == "quota"
    assert out["rate_limited_until"]
    assert out["quota"]["search"]["remaining"] == 3
    # 已写入退避时间 → 下一次连预检都不用做
    assert tr.stats()["rate_limited"] is True


def test_concurrent_refresh_is_busy_not_doubled(temp_db, monkeypatch):
    """抓取进行中时第二次调用直接返回 busy（撞车=双倍突发，最容易被限流）。"""
    _expire_cache()
    monkeypatch.setattr(tr.time, "sleep", lambda *_a, **_k: None)
    monkeypatch.setattr(tr, "_github_quota", lambda *a, **k: _quota())
    monkeypatch.setattr(tr, "_get_json", lambda *_a, **_k: ({"items": []}, {}, 200))

    assert tr._REFRESH_LOCK.acquire(blocking=False)
    try:
        out = tr.refresh(force=True)
    finally:
        tr._REFRESH_LOCK.release()
    assert out["skipped"] is True and out["reason"] == "busy"


def test_core_shortage_skips_dependencies_only(temp_db, monkeypatch):
    """core 配额不够抓依赖库 → 只跳过依赖库（搜索照抓），并如实写明原因。"""
    _expire_cache()
    monkeypatch.setattr(tr.time, "sleep", lambda *_a, **_k: None)
    monkeypatch.setattr(tr, "_github_quota", lambda *a, **k: _quota(core_remaining=2))
    monkeypatch.setattr(tr, "_get_json", lambda *_a, **_k: ({"items": []}, {}, 200))
    out = tr.refresh(force=True)
    dep = out["detail"]["dependencies"]
    assert dep["skipped"] is True
    assert "core 配额" in dep["error"]
    assert out["detail"]["image3d"]["skipped"] is False
