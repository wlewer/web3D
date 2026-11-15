"""混合兜底「便宜才试」判据（2026-11-06）：

目的：常规 carve 失败后，不能因为「源是 LOD/流式（慢）」就一律跳过混合、直接落空壳房间
（那会把室内展墙/展品整个丢掉 = 穿墙）。只要混合能**低成本**跑到，就应先试混合。

判据三选一：
  ① 快源（PLY / 单级 meta.json，非 lod-meta）
  ② 整场同口径源就绪（_lod_tmp/*_morton.ply —— 混合内部走流式抽稀）
  ③ 预处理缓存命中（carve 刚做过同样的解码：源+大小+mtime+点数 一致）

本测试只验证判据本身（纯函数、只读），不生成任何碰撞产物。
"""
import hashlib
import tempfile
from pathlib import Path

from app.services import collision_convert as cc


def _mk(p: Path, data: bytes = b"x" * 64) -> Path:
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_bytes(data)
    return p


def test_fast_sources_are_cheap(tmp_path):
    ply = _mk(tmp_path / "output.ply")
    ok, why = cc._hybrid_source_is_cheap(tmp_path, ply)
    assert ok and why == "fast_source"

    meta = _mk(tmp_path / "meta.json")
    ok, why = cc._hybrid_source_is_cheap(tmp_path, meta)
    assert ok and why == "fast_source"


def test_lod_meta_without_helpers_is_not_cheap(tmp_path, monkeypatch):
    # 空缓存目录，确保不是"缓存命中"救场
    empty = tmp_path / "cache"
    empty.mkdir()
    monkeypatch.setattr(tempfile, "gettempdir", lambda: str(empty))
    lodmeta = _mk(tmp_path / "lod-meta.json")
    ok, why = cc._hybrid_source_is_cheap(tmp_path, lodmeta)
    assert not ok and why == "slow_source"


def test_morton_source_unlocks_streaming_models(tmp_path, monkeypatch):
    empty = tmp_path / "cache"
    empty.mkdir()
    monkeypatch.setattr(tempfile, "gettempdir", lambda: str(empty))
    # 慢源（.sog）+ 整场同口径 morton 就绪 ⇒ 混合可走流式抽稀（秒级）
    sog = _mk(tmp_path / "scene.sog")
    _mk(tmp_path / "_lod_tmp" / "场景_morton.ply")
    ok, why = cc._hybrid_source_is_cheap(tmp_path, sog)
    assert ok and why == "morton_source"


def test_decode_cache_hit_is_cheap(tmp_path, monkeypatch):
    cache_root = tmp_path / "cache"
    (cache_root / "collision_dec").mkdir(parents=True)
    monkeypatch.setattr(tempfile, "gettempdir", lambda: str(cache_root))

    sog = _mk(tmp_path / "scene.sog")
    st = sog.stat()
    key = f"{sog.resolve()}|{st.st_size}|{int(st.st_mtime)}|{cc.DECIMATE_TARGET}"
    h = hashlib.md5(key.encode("utf-8")).hexdigest()[:16]
    _mk(cache_root / "collision_dec" / f"{h}.ply", b"ply")

    assert cc._decode_cache_ready(sog, cc.DECIMATE_TARGET) is True
    ok, why = cc._hybrid_source_is_cheap(tmp_path, sog)
    assert ok and why == "decode_cache"


def test_no_source_is_not_cheap(tmp_path):
    ok, why = cc._hybrid_source_is_cheap(tmp_path, None)
    assert not ok and why == "no_source"
