"""
平台健康巡检 · 检测真实性单元测试

覆盖：
  · status_color 红黄绿阈值
  · _PORT_BY_NAME 已正确定义（防回归：曾被注释吞掉导致服务自修 NameError）
  · 碰撞产物核对（缺失 / 0 字节 / 不可解析 / 行走不达标 / 正常）
  · 流式入口核对（lod-meta / SOG meta.json / .sog / 缺索引 / 缺分块 / 缺数据文件 / 正常）

全部为纯函数/静态断言，不依赖网络或外部服务；需要文件的用例用 tmp_path，不碰业务数据。
"""
import json

import pytest

from app.services import platform_health as ph
from app.services.health_plugins import _helpers


# ---------------------------------------------------------------- 基础
def test_port_by_name_defined():
    # 回归保护：该行若被注释吞掉，服务掉线自修会抛 NameError 假失败
    assert ph._PORT_BY_NAME == {"backend": 8000, "frontend": 5173}


@pytest.mark.parametrize("counts,expect", [
    ({"high": 1, "medium": 0}, "red"),
    ({"high": 0, "medium": 2}, "yellow"),
    ({"high": 0, "medium": 0}, "green"),
    ({"high": 0, "medium": 0, "low": 3}, "green"),
])
def test_status_color(counts, expect):
    assert ph.status_color(counts) == expect


# ---------------------------------------------------------------- 碰撞产物
def _mk_collision_dir(root, name, with_files=True, size=10):
    d = root / "models" / name
    d.mkdir(parents=True)
    if with_files:
        (d / "scene.voxel.json").write_bytes(b"x" * size)
        (d / "scene.voxel.bin").write_bytes(b"y" * size)
    return d


def test_collision_unverifiable_url():
    out = _helpers.collision_issue_for("m", "", {"has_collision": True})
    assert len(out) == 1 and out[0]["kind"] == "collision_product_unverifiable"
    assert out[0]["severity"] == "high"


def test_collision_missing_product(monkeypatch, tmp_path):
    monkeypatch.setattr(_helpers, "ROOT", tmp_path)
    out = _helpers.collision_issue_for(
        "m", "/static-models/converted/abc/scene.voxel.json", {"has_collision": True})
    assert out[0]["kind"] == "collision_product_missing" and out[0]["severity"] == "high"


def test_collision_empty_product(monkeypatch, tmp_path):
    monkeypatch.setattr(_helpers, "ROOT", tmp_path)
    _mk_collision_dir(tmp_path, "converted/abc", with_files=True, size=0)
    out = _helpers.collision_issue_for(
        "m", "/static-models/converted/abc/scene.voxel.json", {"has_collision": True})
    assert out[0]["kind"] == "collision_product_empty" and out[0]["severity"] == "high"


def test_collision_walk_bad(monkeypatch, tmp_path):
    monkeypatch.setattr(_helpers, "ROOT", tmp_path)
    _mk_collision_dir(tmp_path, "converted/abc", with_files=True, size=10)
    out = _helpers.collision_issue_for(
        "m", "/static-models/converted/abc/scene.voxel.json",
        {"has_collision": True, "walk_ok": False, "walk_issues": ["地面分散"]})
    assert out[0]["kind"] == "collision_walk_bad" and out[0]["severity"] == "medium"


def test_collision_size_mismatch(monkeypatch, tmp_path):
    """记录体积与盘上 bin 不一致 ⇒ 记录描述的不是当前生效产物（《千年处州入画来》实锤）。"""
    monkeypatch.setattr(_helpers, "ROOT", tmp_path)
    _mk_collision_dir(tmp_path, "converted/abc", with_files=True, size=32756)
    out = _helpers.collision_issue_for(
        "m", "/static-models/converted/abc/scene.voxel.json",
        {"has_collision": True, "walk_ok": True, "size_bytes": 69958})
    kinds = [x["kind"] for x in out]
    assert "collision_size_mismatch" in kinds, kinds
    assert any("不是当前生效产物" in x["detail"] for x in out)


def test_collision_size_consistent_ok(monkeypatch, tmp_path):
    """体积一致（含 10% 容差内）不该报，避免正常压缩抖动造成噪声告警。"""
    monkeypatch.setattr(_helpers, "ROOT", tmp_path)
    _mk_collision_dir(tmp_path, "converted/abc", with_files=True, size=70000)
    out = _helpers.collision_issue_for(
        "m", "/static-models/converted/abc/scene.voxel.json",
        {"has_collision": True, "walk_ok": True, "size_bytes": 69958})
    assert out == [], out


def test_collision_no_size_recorded(monkeypatch, tmp_path):
    """老记录没有 size_bytes 时不下结论（宁可漏报不误报）。"""
    monkeypatch.setattr(_helpers, "ROOT", tmp_path)
    _mk_collision_dir(tmp_path, "converted/abc", with_files=True, size=10)
    out = _helpers.collision_issue_for(
        "m", "/static-models/converted/abc/scene.voxel.json", {"has_collision": True})
    assert out == [], out


def test_collision_healthy(monkeypatch, tmp_path):
    monkeypatch.setattr(_helpers, "ROOT", tmp_path)
    _mk_collision_dir(tmp_path, "converted/abc", with_files=True, size=10)
    out = _helpers.collision_issue_for(
        "m", "/static-models/converted/abc/scene.voxel.json",
        {"has_collision": True, "walk_ok": True})
    assert out == []


# ---------------------------------------------------------------- 流式入口
def test_stream_unresolved():
    out = _helpers.stream_issue_for("m", "", None)
    assert out[0]["kind"] == "stream_entry_unresolved" and out[0]["severity"] == "high"


def test_stream_file_missing(tmp_path):
    out = _helpers.stream_issue_for("m", "/x/meta.json", tmp_path / "nope.json")
    assert out[0]["kind"] == "stream_entry_missing" and out[0]["severity"] == "high"


def test_stream_lod_meta_ok(tmp_path):
    d = tmp_path
    (d / "0_0").mkdir()
    (d / "0_0" / "meta.json").write_text("{}", encoding="utf-8")
    (d / "lod-meta.json").write_text(
        json.dumps({"counts": [100, 50], "filenames": ["0_0/meta.json"]}), encoding="utf-8")
    assert _helpers.stream_issue_for("m", "/x/lod-meta.json", d / "lod-meta.json") == []


def test_stream_lod_empty_counts(tmp_path):
    p = tmp_path / "lod-meta.json"
    p.write_text(json.dumps({"counts": [0], "filenames": []}), encoding="utf-8")
    out = _helpers.stream_issue_for("m", "/x/lod-meta.json", p)
    assert out[0]["kind"] == "lod_index_empty"


def test_stream_lod_missing_chunks(tmp_path):
    p = tmp_path / "lod-meta.json"
    p.write_text(json.dumps({"counts": [100], "filenames": ["0_0/meta.json"]}), encoding="utf-8")
    out = _helpers.stream_issue_for("m", "/x/lod-meta.json", p)
    assert out[0]["kind"] == "lod_chunks_missing"


def test_stream_sog_meta_ok(tmp_path):
    (tmp_path / "means_l.webp").write_bytes(b"x")
    (tmp_path / "scales.webp").write_bytes(b"x")
    (tmp_path / "quats.webp").write_bytes(b"x")
    p = tmp_path / "meta.json"
    p.write_text(json.dumps({
        "count": 1000,
        "means": {"files": ["means_l.webp"]},
        "scales": {"files": ["scales.webp"]},
        "quats": {"files": ["quats.webp"]},
    }), encoding="utf-8")
    assert _helpers.stream_issue_for("m", "/x/meta.json", p) == []


def test_stream_sog_meta_empty_count(tmp_path):
    p = tmp_path / "meta.json"
    p.write_text(json.dumps({"count": 0}), encoding="utf-8")
    out = _helpers.stream_issue_for("m", "/x/meta.json", p)
    assert out[0]["kind"] == "sog_meta_empty"


def test_stream_sog_data_missing(tmp_path):
    p = tmp_path / "meta.json"
    p.write_text(json.dumps({"count": 100, "means": {"files": ["means_l.webp"]}}),
                 encoding="utf-8")
    out = _helpers.stream_issue_for("m", "/x/meta.json", p)
    assert out[0]["kind"] == "sog_data_missing"


def test_stream_sog_binary(tmp_path):
    p = tmp_path / "model.sog"
    p.write_bytes(b"")
    out = _helpers.stream_issue_for("m", "/x/model.sog", p)
    assert out[0]["kind"] == "sog_empty"
    p.write_bytes(b"data")
    assert _helpers.stream_issue_for("m", "/x/model.sog", p) == []


def test_stream_unreadable_json(tmp_path):
    p = tmp_path / "meta.json"
    p.write_text("{not json", encoding="utf-8")
    out = _helpers.stream_issue_for("m", "/x/meta.json", p)
    assert out[0]["kind"] == "stream_index_unreadable"


# ---------------------------------------------------------------- 资产引用（404/空文件）
def test_asset_rel_variants():
    p1 = _helpers.asset_rel("/static-models/converted/a/model.spz")
    p2 = _helpers.asset_rel("/static/previews/a.webp")
    assert p1 is not None and p1.parts[-1] == "model.spz" and "models" in p1.parts
    # ★ /static/previews 的挂载根是**项目根 previews/**（main.py:615），不是 backend/static/previews。
    #   旧实现按 backend/static 找，文件明明在盘上却报"资产缺失"（实测"草莓"= 假红）。
    assert p2 is not None and p2.parts[-1] == "a.webp" and "previews" in p2.parts
    assert "static" not in p2.parts, "/static/previews 不该解析到 backend/static 下面"
    assert _helpers.asset_rel("https://cdn.example.com/x.webp") is None
    assert _helpers.asset_rel("") is None


def test_asset_issue_skip_external():
    assert _helpers.asset_issue_for("m", "thumbnail_url", None, "medium") == []


def test_asset_issue_missing(tmp_path):
    out = _helpers.asset_issue_for("m", "thumbnail_url", tmp_path / "nope.webp", "medium")
    assert out[0]["kind"] == "asset_missing" and out[0]["severity"] == "medium"


def test_asset_issue_empty(tmp_path):
    p = tmp_path / "a.webp"
    p.write_bytes(b"")
    out = _helpers.asset_issue_for("m", "model_url", p, "high")
    assert out[0]["kind"] == "asset_empty" and out[0]["severity"] == "high"


def test_asset_issue_ok(tmp_path):
    p = tmp_path / "a.webp"
    p.write_bytes(b"data")
    assert _helpers.asset_issue_for("m", "model_url", p, "high") == []


# ---------------------------------------------------------------- 扫描分级（默认不全量）
def test_default_run_excludes_full_scan_checks(monkeypatch):
    """默认巡检不得跑源码全量扫描；必须由 full_scan=True 显式开启。"""
    import asyncio
    from app.services import platform_health as ph

    full = {c["name"] for c in ph._CHECKS.values() if c.get("full_scan")}
    assert {"route_shadow", "api_contract", "unawaited_coroutine"} <= full

    # 只验证巡检项选择逻辑：真实 checker 含全盘 IO（outputs_storage 扫描大目录会拖死单测）
    for name in list(ph._CHECKS):
        patched = dict(ph._CHECKS[name])
        patched["fn"] = lambda ctx: []
        monkeypatch.setitem(ph._CHECKS, name, patched)
    monkeypatch.setattr(ph, "_CHECK_CACHE", {})   # 隔离 TTL 缓存，防 no-op 结果泄漏到后续测试

    rep = asyncio.run(ph.run_checks(deep=False, persist=False))
    assert rep["full_scan"] is False
    assert not (set(rep["checks_run"]) & full), "默认巡检不应包含全量扫描项"
    assert full <= set(rep["skipped_full"]), "被跳过的全量项必须如实披露"


# ---------------------------------------------------------------- LLM 错误分类（E2' G）
def test_llm_error_retryable_classification():
    """只有限流/超时/5xx 可重试；参数/鉴权/校验错误不可重试（避免无效降级）。"""
    from app.services.llm.llm_client import _parse_error

    assert _parse_error(429, "{}")["retryable"] is True
    assert _parse_error(500, "{}")["retryable"] is True
    assert _parse_error(503, "{}")["retryable"] is True
    assert _parse_error(408, "{}")["retryable"] is True
    assert _parse_error(400, "{}")["retryable"] is False
    assert _parse_error(401, "{}")["retryable"] is False
    assert _parse_error(404, "{}")["retryable"] is False
    assert _parse_error(422, "{}")["retryable"] is False


# ---------------------------------------------------------------- 孤儿任务 / 无主产物
def test_fix_orphan_archives_record(tmp_path, monkeypatch):
    """源模型已删除的孤儿任务：归档为 failed 并写明原因（不再计入"转换中"）。"""
    import sqlite3
    db = tmp_path / "h.db"
    c = sqlite3.connect(db)
    c.execute("CREATE TABLE convert_tasks(id TEXT, task_id TEXT, status TEXT, progress INT,"
              " message TEXT, updated_at TEXT)")
    c.execute("INSERT INTO convert_tasks VALUES('1','auto-lod-x','running',5,'','2026-01-01 00:00:00')")
    c.commit()
    c.close()
    monkeypatch.setattr(ph, "DB", db)
    ok, act = ph._fix_orphan({"id": "1", "task_id": "auto-lod-x"})
    assert ok and "孤儿" in act
    c = sqlite3.connect(db)
    row = c.execute("SELECT status, progress, message FROM convert_tasks").fetchone()
    c.close()
    assert row[0] == "failed" and row[1] == 0 and "源模型已删除" in row[2]


def test_orphan_dirs_only_unreferenced_and_old(tmp_path, monkeypatch):
    """无主产物判定：被引用/近期写入的目录都不算，只有"无引用且 30 分钟未写入"才入选。"""
    import os
    import time
    from app.services.health_plugins import orphan_outputs as oo

    base = tmp_path / "converted"
    base.mkdir()
    keep = base / "keep"
    keep.mkdir()
    (keep / "a.bin").write_bytes(b"x" * 10)
    orphan = base / "orphan"
    orphan.mkdir()
    (orphan / "b.bin").write_bytes(b"y" * 20)
    fresh = base / "fresh"
    fresh.mkdir()
    (fresh / "c.bin").write_bytes(b"z")

    old = time.time() - 3600
    os.utime(keep, (old, old))
    os.utime(orphan, (old, old))
    os.utime(fresh, None)          # 近期写入（可能在建造中）→ 不能动

    monkeypatch.setattr(oo, "CONVERTED", base)
    res = oo.orphan_dirs({"keep"})
    assert {p.name for p, _, _ in res} == {"orphan"}
    p, size, files = res[0]
    assert size == 20 and files == 1
