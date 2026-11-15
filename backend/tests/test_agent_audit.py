# -*- coding: utf-8 -*-
"""智能体审计闭环测试（表/写入/查询/脱敏/失败不抛）"""
import sqlite3

import pytest

from app.services import agent_audit as audit


@pytest.fixture()
def tmp_db(tmp_path, monkeypatch):
    db = tmp_path / "audit.db"
    sqlite3.connect(str(db)).close()          # 建空文件，满足 init 的 is_file
    monkeypatch.setattr(audit, "DB", db)
    assert audit.init() is True
    return db


def test_record_and_list(tmp_db):
    n = audit.record_batch([
        {"tool": "health.summary", "risk": "read", "ok": True, "duration_ms": 12,
         "args": {"scope": "global"}, "result": {"total": 7}},
        {"tool": "model.setVisibility", "risk": "write", "ok": False,
         "error": "PERMISSION_DENIED", "duration_ms": 3},
    ], session_id="s1", user_id="u1", plane="admin")
    assert n == 2

    rows = audit.list_calls(limit=10)
    assert len(rows) == 2
    assert rows[0]["tool"] == "model.setVisibility"      # 倒序
    assert rows[1]["ok"] == 1
    assert rows[0]["session_id"] == "s1"

    only_err = audit.list_calls(only_error=True)
    assert len(only_err) == 1 and only_err[0]["ok"] == 0

    by_session = audit.list_calls(session_id="s1")
    assert len(by_session) == 2


def test_digest_masks_secrets():
    s = audit.digest({"api_key": "sk-abc123456", "note": "ok", "authorization": "Bearer xyz"})
    assert "sk-abc123456" not in s
    assert "xyz" not in s
    assert "***" in s


def test_stats(tmp_db):
    audit.record_batch([
        {"tool": "a", "ok": True, "duration_ms": 10},
        {"tool": "a", "ok": True, "duration_ms": 20},
        {"tool": "b", "ok": False, "duration_ms": 5, "error": "x"},
    ], session_id="s2")
    st = audit.stats(hours=24)
    assert st["total"] == 3
    assert st["ok"] == 2
    assert st["error"] == 1
    assert st["top_tools"][0]["tool"] == "a"


def test_failure_never_raises(monkeypatch, tmp_path):
    """审计写失败必须静默返回 0，绝不抛给业务。"""
    monkeypatch.setattr(audit, "DB", tmp_path / "nope" / "x.db")
    assert audit.record_batch([{"tool": "a", "ok": True}]) == 0
    assert audit.list_calls() == []
    assert audit.stats()["total"] == 0


# ---------------------------------------------------------------- 领域知识卡检索
def test_knowledge_search_ranks_relevant():
    from app.services import knowledge_cards as kb

    r = kb.search("LOD 分块 多大 合适")
    assert r and r[0]["id"] == "lod-chunk-cost"
    assert r[0]["score"] > 0
    assert r[0]["source"], "知识卡必须有出处"


def test_knowledge_search_collision_and_orientation():
    from app.services import knowledge_cards as kb

    assert kb.search("碰撞体 走不动 地面 不连续")[0]["id"] == "collision-voxel"
    assert kb.search("模型 进来 倒立 朝向")[0]["id"] == "3dgs-orientation"


def test_knowledge_search_unknown_returns_empty():
    from app.services import knowledge_cards as kb

    assert kb.search("今天天气怎么样") == []
    assert kb.search("") == []


# ---------------------------------------------------------------- 连通测试错误脱敏
def test_model_test_masks_secret_in_error():
    from app.api.v1.llm_models import _mask_text

    assert "sk-ABC123456789" not in _mask_text("Incorrect API key provided: sk-ABC123456789")
    assert "***" in _mask_text("Incorrect API key provided: sk-ABC123456789")
    assert "abc.def" not in _mask_text("Authorization: Bearer abc.def_ghi")
