# -*- coding: utf-8 -*-
"""后端日志增量扫描：只报新 Traceback/ERROR，噪声过滤，游标只前进。"""
from pathlib import Path

from app.services.health_plugins import backend_error_log as bel


def test_parse_traceback_and_error():
    txt = """
2026-11-13 10:00:00 ERROR sqlalchemy.engine.Engine SELECT 1
2026-11-13 10:00:01 ERROR something failed: boom
Traceback (most recent call last):
  File "x.py", line 1, in <module>
    raise ValueError("bad")
ValueError: bad
"""
    items = bel.parse_errors(txt)
    kinds = {i["kind"] for i in items}
    assert "backend_traceback" in kinds and "backend_error" in kinds
    tb = next(i for i in items if i["kind"] == "backend_traceback")
    assert "ValueError: bad" in tb["signature"]
    # sqlalchemy 噪声被过滤
    assert all("sqlalchemy.engine" not in i["signature"] for i in items)


def test_parse_dedupes_same_signature():
    txt = "Traceback (most recent call last):\n  File 'a'\n  RuntimeError: same\n" * 3
    items = bel.parse_errors(txt)
    assert len(items) == 1 and items[0]["count"] == 3


def test_read_new_incremental(tmp_path, monkeypatch):
    f = tmp_path / "uvicorn.err.log"
    f.write_text("old content\n", encoding="utf-8")
    st = {}
    txt, st = bel._read_new(f, st, advance=True)
    assert txt == "" or "old content" in txt      # 首次只从末尾起算
    with f.open("a", encoding="utf-8") as fh:
        fh.write("Traceback (most recent call last):\n  File 'b'\n  KeyError: k\n")
    txt2, st2 = bel._read_new(f, st, advance=True)
    assert "KeyError: k" in txt2
    txt3, _ = bel._read_new(f, st2, advance=True)
    assert txt3 == ""                              # 没有新内容就不重复报
