# -*- coding: utf-8 -*-
"""数据转换（SQLite → PostgreSQL 交付数据）单测
覆盖：PG 字面量转义 / 转换预检 / 导出 SQL（建表 + INSERT + 幂等 + 收尾）/ 入参校验
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

import pytest

from app.services import ops_center as ops


def test_sql_literal_escaping():
    assert ops._sql_literal(None) == "NULL"
    assert ops._sql_literal(True) == "TRUE" and ops._sql_literal(False) == "FALSE"
    assert ops._sql_literal(12) == "12"
    assert ops._sql_literal("a'b") == "'a''b'"
    assert ops._sql_literal({"a": 1}).startswith("'") and ops._sql_literal({"a": 1}).endswith("'::jsonb")
    lit = ops._sql_literal(b"\x01\x02")
    assert lit.startswith("'") and lit.endswith("'") and "0102" in lit


def test_convert_preview_reads_real_schema():
    pv = ops.convert_preview()
    assert pv["ok"] is True
    assert len(pv["tables"]) >= 30           # ORM 表都在
    assert pv["total_rows"] > 0
    assert all("rows" in t and "in_source" in t for t in pv["tables"])


def test_export_sql_subset(tmp_path, monkeypatch):
    log = []
    out = tmp_path / "x.sql"
    # 只导一张小表，验证格式（避免测试里生成 87MB）
    res = ops._export_pg_sql(out, log.append, tables=["users"])
    text = out.read_text(encoding="utf-8")
    assert res["tables"] == 1 and res["rows"] >= 1
    assert "CREATE TABLE IF NOT EXISTS users" in text
    assert 'INSERT INTO "users"' in text
    assert "ON CONFLICT DO NOTHING" in text
    assert text.rstrip().endswith("COMMIT;")
    # 幂等 & 语法骨架
    assert text.count("BEGIN;") == 1


def test_start_convert_requires_an_output():
    assert ops.start_convert(emit_sql=False)["ok"] is False
    r = ops.start_convert(pg_url="mysql://x", emit_sql=False)
    assert r["ok"] is False and "PostgreSQL" in r["error"]
    r2 = ops.start_convert(pg_url="postgresql://x", mode="bogus", emit_sql=False)
    assert r2["ok"] is False and "mode" in r2["error"]


def test_pack_kinds_include_frontend():
    assert "pack_frontend" in ops.PACK_KINDS
    assert ops.PACK_KINDS["pack_frontend"][1] == "npm:build"
    # 未知类型一律拒绝（安全）
    assert ops.start_pack("npm:run rm")["ok"] is False


def test_export_masks_secrets_and_emits_enum_fk_sequence(tmp_path):
    """交付红线：真实 API key 不能进 SQL；enum/外键/序列必须齐（否则客户导入会失败）。"""
    out = tmp_path / "a.sql"
    logs = []
    res = ops._export_pg_sql(out, logs.append, tables=["api_key_configs", "users"])
    text = out.read_text(encoding="utf-8")
    assert res["tables"] == 2
    # ① 枚举类型（users.role/status 用 native enum）
    assert "CREATE TYPE" in text and '"user_role"' in text
    # ② 外键放到建表之后补
    assert "ALTER TABLE" in text
    # ③ 自增序列对齐，避免客户后续插入撞主键
    assert "setval(" in text
    # ④ 敏感值被置空（开发机真 key 不许出包）
    assert "HUNYUAN3D_SECRET_ID" in text          # 键名还在（客户可填）
    assert "AKIDBKQwNnPPGuT2UlbJrCKFICuS4scM5hBW" not in text
    assert any("掩码" in line for line in logs)
