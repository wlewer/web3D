# -*- coding: utf-8 -*-
"""AI 会话记忆单测（不依赖 HTTP）

覆盖：会话 upsert / 消息幂等追加 / 标题过滤与分页 / 详情顺序 / 单删批删 / 本地导入幂等。
"""
import sqlite3
import sys
import os

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.services import agent_memory as mem


@pytest.fixture()
def temp_db(tmp_path, monkeypatch):
    db = tmp_path / "mem.db"
    sqlite3.connect(db).close()
    monkeypatch.setattr(mem, "DB", db)
    monkeypatch.setattr(mem, "_inited", False)
    assert mem.init()
    return db


def test_sync_rejects_other_owner(temp_db):
    import asyncio
    from fastapi import HTTPException
    from app.api.v1 import ai_memory as api

    class OtherUser:
        username = "other"

    mem.upsert_conversation("owned-1", title="别人的会话", user_id="alice")
    body = api.SyncBody(conversation_id="owned-1", message=None)
    with pytest.raises(HTTPException) as ei:
        asyncio.run(api.sync_conversation(body, OtherUser()))
    assert ei.value.status_code == 403


def test_message_idempotent(temp_db):
    mem.upsert_conversation("c1", title="你好", user_id="admin", agent_id="m1")
    assert mem.append_message("c1", mid="m1", role="user", content="你好", created_at="2026-11-12 10:00:00") is True
    # 同一 message id 再同步一次 → 不算新增
    assert mem.append_message("c1", mid="m1", role="user", content="你好", created_at="2026-11-12 10:00:00") is False
    assert mem.append_message("c1", mid="m2", role="assistant", content="你好！", source="model",
                              created_at="2026-11-12 10:00:01") is True

    conv = mem.get_conversation("c1")["conversation"]
    assert conv["message_count"] == 2
    msgs = mem.get_conversation("c1")["messages"]
    assert [m["role"] for m in msgs] == ["user", "assistant"]
    assert msgs[0]["content"] == "你好"


def test_auto_create_conversation_when_message_first(temp_db):
    mem.append_message("c2", mid="x1", role="user", content="只有消息没有会话壳")
    data = mem.get_conversation("c2")
    assert data and data["conversation"]["title"].startswith("只有消息")
    assert len(data["messages"]) == 1


def test_list_filter_and_pagination(temp_db):
    for i in range(3):
        mem.upsert_conversation(f"c{i}", title=f"会话-{i}")
        mem.append_message(f"c{i}", mid=f"m{i}", role="user", content="hi")
    page1 = mem.list_conversations(page=1, page_size=2)
    assert page1["total"] == 3 and len(page1["items"]) == 2
    page2 = mem.list_conversations(page=2, page_size=2)
    assert len(page2["items"]) == 1
    hit = mem.list_conversations(title="会话-1")
    assert hit["total"] == 1 and hit["items"][0]["id"] == "c1"


def test_delete_and_batch(temp_db):
    for i in range(3):
        mem.upsert_conversation(f"d{i}", title=f"d{i}")
        mem.append_message(f"d{i}", mid=f"mm{i}", role="user", content="x")
    assert mem.delete_conversation("d0") is True
    assert mem.get_conversation("d0") is None
    assert mem.delete_many(["d1", "d2"]) == 2
    assert mem.list_conversations()["total"] == 0


def test_import_preserves_original_created_at(temp_db):
    items = [{
        "id": "old-1", "title": "历史会话", "createdAt": 1762800000000,
        "turns": [{"id": "o1", "role": "user", "text": "很久以前的问题", "createdAt": 1762800000000}],
    }]
    mem.import_conversations(items, user_id="admin")
    conv = mem.get_conversation("old-1")["conversation"]
    # 导入不应把创建时间改成"刚刚导入"（1762800000000 → 2025-11-10 本地时间）
    assert conv["created_at"].startswith("2025-11-11")


def test_detail_returns_latest_n_ascending(temp_db):
    mem.upsert_conversation("long-1", title="长会话")
    for i in range(5):
        mem.append_message("long-1", mid=f"lm{i}", role="user" if i % 2 == 0 else "assistant",
                           content=f"m{i}", created_at=f"2026-11-12 10:00:0{i}")
    data = mem.get_conversation("long-1", limit=2)
    assert data["truncated"] is True and data["total_messages"] == 5
    assert [m["content"] for m in data["messages"]] == ["m3", "m4"]   # 最近 2 条，且正序


def test_get_owner(temp_db):
    mem.upsert_conversation("own-1", title="t", user_id="alice")
    assert mem.get_owner("own-1") == "alice"
    assert mem.get_owner("nope") is None


def test_concurrent_append_seq_unique(temp_db):
    mem.upsert_conversation("conc-1", title="并发")
    import threading
    errors = []

    def work(i):
        try:
            mem.append_message("conc-1", mid=f"cm{i}", role="user", content=f"x{i}")
        except Exception as e:  # noqa: BLE001
            errors.append(e)

    threads = [threading.Thread(target=work, args=(i,)) for i in range(8)]
    [t.start() for t in threads]
    [t.join() for t in threads]
    assert not errors, errors
    c = sqlite3.connect(temp_db)
    try:
        seqs = [r[0] for r in c.execute("SELECT seq FROM ai_messages WHERE conversation_id='conc-1' ORDER BY seq")]
        ids = [r[0] for r in c.execute("SELECT id FROM ai_messages WHERE conversation_id='conc-1'")]
    finally:
        c.close()
    assert len(ids) == 8
    assert len(set(seqs)) == 8          # 并发下 seq 不撞号


def test_import_idempotent(temp_db):
    items = [{
        "id": "local-1", "title": "本地会话", "createdAt": 1762900000000,
        "turns": [
            {"id": "t1", "role": "user", "text": "问", "createdAt": 1762900000000},
            {"id": "t2", "role": "assistant", "text": "答", "createdAt": 1762900001000, "tools": ["health.issues"]},
        ],
    }]
    first = mem.import_conversations(items, user_id="admin")
    second = mem.import_conversations(items, user_id="admin")
    assert first["messages"] == 2
    assert second["messages"] == 0          # 再次导入不重复
    data = mem.get_conversation("local-1")
    assert data["conversation"]["message_count"] == 2
    assert data["messages"][1]["tools"] == ["health.issues"]
