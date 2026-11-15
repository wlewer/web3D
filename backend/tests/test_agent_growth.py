# -*- coding: utf-8 -*-
"""智能体自我成长（agent_growth）单测

验证要点：
  · 经验必填校验（标题/根因）
  · **只有已验证经验才可被检索**（未验证绝不能当事实）
  · 知识缺口累加
  · 提案由真实数据生成、去重、已驳回不自动重开
  · 某张源表缺失时整轮分析不崩（容错）
"""
import sqlite3
import sys
import os
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.services import agent_growth as g


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db = tmp_path / "growth.db"
    sqlite3.connect(db).close()
    monkeypatch.setattr(g, "DB", db)
    monkeypatch.setattr(g, "_inited", False)
    assert g.init()
    return db


def test_add_requires_title_and_root_cause(temp_db):
    with pytest.raises(ValueError):
        g.add_lesson(title="", root_cause="x")
    with pytest.raises(ValueError):
        g.add_lesson(title="t", root_cause="   ")


def test_only_verified_lessons_are_searchable(temp_db):
    g.add_lesson(title="切页取消请求被当成网络错误", root_cause="axios 取消未过滤",
                 problem="异常列表出现 网络错误(canceled)", steps=["拦截器识别 isCanceledError"],
                 verified=False)
    assert g.search_lessons("切页 取消 网络错误") == []      # 未验证：不可检索

    row = g.list_lessons()[0]
    assert g.verify_lesson(row["id"], note="复测 24h 无新增", by="test")
    hits = g.search_lessons("切页 取消 网络错误")
    assert len(hits) == 1
    assert hits[0]["type"] == "lesson"
    assert hits[0]["source"].startswith("已验证经验")
    assert any(f["k"] == "根因" for f in hits[0]["facts"])


def test_same_fingerprint_unverified_dedup_but_verified_kept(temp_db):
    fp = "check|kind|sub"
    a = g.add_lesson(title="初版结论", root_cause="根因A", fingerprint=fp, verified=False)
    b = g.add_lesson(title="修订结论", root_cause="根因B", fingerprint=fp, verified=False)
    assert a["id"] == b["id"]                # 同指纹未验证：更新而非堆一条
    rows = g.list_lessons(fingerprint=fp)
    assert len(rows) == 1 and rows[0]["title"] == "修订结论"

    # 验证后再写同指纹：保留历史（新插一条）
    assert g.verify_lesson(a["id"], note="复测通过")
    c = g.add_lesson(title="后续补充", root_cause="根因C", fingerprint=fp, verified=False)
    assert c["id"] != a["id"]
    assert len(g.list_lessons(fingerprint=fp)) == 2


def test_kb_miss_accumulates(temp_db):
    g.record_kb_miss("LOD 分块多大？")
    g.record_kb_miss("LOD分块多大")
    c = sqlite3.connect(temp_db)
    try:
        n = c.execute("SELECT count FROM kb_misses").fetchone()[0]
    finally:
        c.close()
    assert n == 2


def test_generate_proposals_from_real_table_and_no_reopen(temp_db):
    now = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
    c = sqlite3.connect(temp_db)
    try:
        c.execute(
            "CREATE TABLE frontend_errors(id INTEGER PRIMARY KEY, fingerprint TEXT, kind TEXT,"
            " source TEXT, message TEXT, route TEXT, count INT, status TEXT, first_seen TEXT, last_seen TEXT)"
        )
        c.execute(
            "INSERT INTO frontend_errors(fingerprint,kind,source,message,route,count,status,first_seen,last_seen)"
            " VALUES('fp1','error','frontend','boom at /admin','/admin/x',9,'open',?,?)", (now, now)
        )
        c.commit()
    finally:
        c.close()

    rep = g.generate_proposals()
    assert rep["created"] >= 1
    rows = g.list_proposals()
    hit = [r for r in rows if r["kind"] == "repeat_error"]
    assert hit and hit[0]["status"] == "draft"
    assert hit[0]["evidence"]["count"] == 9
    assert hit[0]["verify_plan"]

    # 驳回后再次分析不应自动重开（避免反复打扰）
    assert g.set_proposal_status(hit[0]["id"], "rejected", by="test")
    g.generate_proposals()
    again = [r for r in g.list_proposals() if r["kind"] == "repeat_error"][0]
    assert again["status"] == "rejected"


def test_generate_proposals_survives_missing_source_tables(temp_db):
    # 只有 growth 自己的表，没有 frontend_errors / health_issue_states
    rep = g.generate_proposals()
    assert set(rep.keys()) == {"created", "updated", "total"}
