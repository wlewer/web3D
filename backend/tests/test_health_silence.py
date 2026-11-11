"""静默规则 + 根因抑制 单测
验证要点：
- 新建必须带到期（超长自动钳到 30 天），kind/scope/fingerprint 三种匹配
- 到期自动恢复（sweep 标记 expired，不再生效），手动解除保留历史
- 抑制：根因存在时派生问题打 inhibited_by，不删除、不隐藏
- 规则库/表坏掉时 apply_rules 不抛（返回 0 统计）
"""
import sqlite3
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.services import health_silence as hs


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db = tmp_path / "hs.db"
    sqlite3.connect(db).close()
    monkeypatch.setattr(hs, "DB", db)
    assert hs.init()
    return db


def _issue(**kw):
    base = {"check": "collision_integrity", "kind": "collision_walk_disabled",
            "scope": "pipeline", "subject": "国际帆船展厅", "severity": "low"}
    base.update(kw)
    return base


def test_add_clamps_hours_and_lists_active(temp_db):
    r = hs.add("kind", "collision_walk_disabled", hours=99999, reason="已决策不开放", created_by="admin")
    assert r["id"] > 0
    # 超过 30 天必须被钳住（不允许永久静默）
    from datetime import datetime
    exp = datetime.strptime(r["expires_at"], "%Y-%m-%d %H:%M:%S")
    cre = datetime.strptime(r["created_at"], "%Y-%m-%d %H:%M:%S")
    assert (exp - cre).days <= hs.MAX_HOURS // 24

    act = hs.active()
    assert len(act) == 1 and act[0]["target"] == "collision_walk_disabled"


def test_match_by_kind_scope_fingerprint(temp_db):
    hs.add("kind", "collision_walk_disabled", hours=2)
    hs.add("scope", "pipeline", hours=2)
    hs.add("fingerprint", "collision_integrity|collision_walk_disabled|展厅X", hours=2)

    issues = [
        _issue(subject="展厅A"),
        _issue(kind="lod_missing", subject="B"),
        _issue(kind="lod_missing", subject="展厅X", check="collision_integrity"),
    ]
    st = hs.apply_rules(issues)
    assert st["silenced"] == 3
    assert all(i.get("silenced") for i in issues)
    assert issues[0]["silence_until"]


def test_expiry_restores(temp_db):
    r = hs.add("kind", "lod_missing", hours=1)
    # 直接把到期时间改成过去，模拟到期
    c = sqlite3.connect(temp_db)
    c.execute("UPDATE health_silences SET expires_at='2000-01-01 00:00:00' WHERE id=?", (r["id"],))
    c.commit(); c.close()

    n = hs.sweep()
    assert n == 1
    assert hs.active() == []
    hist = hs.history()
    assert hist[0]["ended_reason"] == "expired" and hist[0]["revoked_at"]

    issues = [_issue(kind="lod_missing")]
    assert hs.apply_rules(issues)["silenced"] == 0


def test_revoke_keeps_history(temp_db):
    r = hs.add("kind", "tsc_error", hours=5, created_by="admin")
    assert hs.revoke(r["id"], by="admin") is True
    assert hs.revoke(r["id"], by="admin") is False   # 幂等：已结束不再算成功
    assert hs.active() == []
    assert hs.history()[0]["ended_reason"] == "manual"


def test_inhibition_marks_dependent_only():
    issues = [
        _issue(kind="db_unreachable", check="services", severity="high"),
        _issue(kind="db_missing", check="db_schema"),
    ]
    st = hs.apply_rules(issues)
    assert st["inhibited"] == 1
    assert issues[0].get("inhibited_by") is None        # 根因本身不被抑制
    assert issues[1]["inhibited_by"] == "db_unreachable"  # 派生被标注，但仍在列表里


def test_rules_failure_never_breaks_checks(monkeypatch):
    def boom():
        raise RuntimeError("db down")
    monkeypatch.setattr(hs, "sweep", boom)
    issues = [_issue()]
    st = hs.apply_rules(issues)   # 不能抛
    assert st["silenced"] == 0


# ---------------------------------------------------------------- 与巡检集成
def _register_probe(name, kind, severity="high"):
    from app.services import platform_health as ph

    def _probe(ctx):
        return [{"kind": kind, "severity": severity, "subject": "probe", "detail": "probe issue"}]

    deco = ph.register_check(name, scope="infra", order=999, title="probe",
                             default_severity=severity, module="test",
                             description="测试探针", boundary="只读")
    deco(_probe)
    return name


def test_run_checks_marks_silenced_and_excludes_from_status(temp_db):
    import asyncio
    from app.services import platform_health as ph

    name = _register_probe("t_silence_probe", "probe_silenced")
    try:
        hs.add("kind", "probe_silenced", hours=2, reason="测试静默", created_by="pytest")
        rep = asyncio.run(ph.run_checks(deep=False, persist=False, kinds=[name]))
        assert rep["counts"]["total"] == 1
        assert rep["counts"]["silenced"] == 1
        assert rep["active_counts"]["total"] == 0
        assert rep["status"] == "green"          # 静默项不计入状态
        assert rep["issues"][0]["silenced"] is True
        assert rep["rules"]["silenced"] == 1
    finally:
        ph._CHECKS.pop(name, None)


def test_run_checks_inhibits_dependent(temp_db):
    import asyncio
    from app.services import platform_health as ph

    root = _register_probe("t_root_probe", "db_unreachable")
    dep = _register_probe("t_dep_probe", "db_missing")
    try:
        rep = asyncio.run(ph.run_checks(deep=False, persist=False, kinds=[root, dep]))
        by_kind = {i["kind"]: i for i in rep["issues"]}
        assert by_kind["db_unreachable"].get("inhibited_by") is None
        assert by_kind["db_missing"]["inhibited_by"] == "db_unreachable"
        assert rep["counts"]["inhibited"] == 1
        assert rep["active_counts"]["total"] == 1   # 只有根因计入
    finally:
        ph._CHECKS.pop(root, None)
        ph._CHECKS.pop(dep, None)
