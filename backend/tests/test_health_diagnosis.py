"""诊断卡（health_diagnoses）单测
验证要点：必填校验 / 指纹口径 / actions 截断 / 同指纹最多保留 50 张 / 批量计数 / 失败不抛。
"""
import sqlite3
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.services import health_diagnosis as hd


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db = tmp_path / "hd.db"
    sqlite3.connect(db).close()
    monkeypatch.setattr(hd, "DB", db)
    assert hd.init()
    return db


def test_fingerprint_and_add(temp_db):
    fp = hd.fingerprint_of("collision_integrity", "collision_walk_disabled", "展厅A")
    assert fp == "collision_integrity|collision_walk_disabled|展厅A"

    card = hd.add(fingerprint=fp, summary="产物不达标，已决策不开放行走",
                  root_cause="旧批次碰撞体验收未达标", actions=["保留飞行碰撞", "重建后再评估"],
                  confidence="high", created_by="admin")
    assert card["id"] > 0
    items = hd.list_for(fp)
    assert len(items) == 1
    assert items[0]["actions"] == ["保留飞行碰撞", "重建后再评估"]
    assert items[0]["confidence"] == "high"


def test_requires_summary_and_fp(temp_db):
    with pytest.raises(ValueError):
        hd.add(fingerprint="", summary="x")
    with pytest.raises(ValueError):
        hd.add(fingerprint="a|b|c", summary="   ")


def test_actions_truncated(temp_db):
    fp = "c|k|s"
    hd.add(fingerprint=fp, summary="s", actions=[f"step{i}" for i in range(40)])
    acts = hd.list_for(fp)[0]["actions"]
    assert len(acts) == hd.MAX_ACTIONS


def test_keep_latest_50_per_fingerprint(temp_db):
    fp = "c|k|s"
    for i in range(55):
        hd.add(fingerprint=fp, summary=f"s{i}")
    items = hd.list_for(fp, limit=50)
    assert len(items) == 50
    assert items[0]["summary"] == "s54"          # 最新在前的
    assert items[-1]["summary"] != "s0"          # 最早的已被裁剪


def test_counts_and_recent(temp_db):
    hd.add(fingerprint="a|b|c", summary="1")
    hd.add(fingerprint="a|b|c", summary="2")
    hd.add(fingerprint="x|y|z", summary="3")
    assert hd.counts_by_fingerprint(["a|b|c", "x|y|z", "none|n|n"]) == {"a|b|c": 2, "x|y|z": 1}
    assert len(hd.recent(limit=10)) == 3
