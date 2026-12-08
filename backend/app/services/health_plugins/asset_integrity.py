# -*- coding: utf-8 -*-
"""插件：模型资产引用完整性（pipeline）。

核对上架模型引用的**真实文件**是否都在盘上且非空——覆盖最常见的静默故障：
  · 卡片缩略图 404（列表/画廊一片空白，但接口照常 200）
  · 主资产文件丢失 / 写成 0 字节（点开白屏）
  · model_url_fallback 失效（主链路失败时无兜底，直接打不开）

与 lod_integrity 分工：本项只核「非索引类」资产（.spz/.ply 主资产、缩略图、fallback）；
.json/.sog 的流式入口与分块由 lod_integrity 负责，避免重复报告。
"""
import sqlite3

from app.services.platform_health import register_check, Ctx, ROOT, _db
from ._helpers import asset_rel, asset_issue_for


_MESH_SUFFIX = ('.glb', '.gltf', '.obj')


def _mesh_magic_issue(name: str, url: str) -> list:
    """★ 2026-11-25 目录真假校验：文件在不代表能渲染。
    实例：17MB 的 ZIP（obj+mtl+png）被存成 .glb ⇒ 引擎全黑，但 stat 一切正常。
    只读前 4 字节（零成本）：.glb 必须是 glTF；.gltf 是 JSON；.obj 不得是 ZIP。"""
    u = (url or '').strip().split('?')[0]
    low = u.lower()
    if not low.endswith(_MESH_SUFFIX):
        return []
    from ._helpers import asset_rel  # noqa: WPS433
    rel = asset_rel(url)
    if not rel:
        return []
    path = ROOT / rel
    if not path.is_file():
        return []   # 丢失已由 asset_issue_for 报告
    try:
        size = path.stat().st_size
        with open(path, 'rb') as f:
            head = f.read(4)
    except Exception:  # noqa: BLE001
        return []
    if size < 1024:
        return [{"kind": "asset_too_small", "severity": "high", "subject": name,
                 "detail": f"{rel} 仅 {size} 字节（疑占位/截断文件）"}]
    if head[:2] == b'PK':
        return [{"kind": "asset_zip_disguised", "severity": "high", "subject": name,
                 "detail": f"{rel} 实为 ZIP 包（文件头 PK），装成网格模型后渲染器无法加载 ⇒ 全黑；建议解包后转 GLB/OBJ"}]
    if low.endswith('.glb') and head != b'glTF':
        return [{"kind": "asset_bad_magic", "severity": "high", "subject": name,
                 "detail": f"{rel} 文件头不是 glTF（{head!r}）⇒ 引擎必黑"}]
    if low.endswith('.gltf') and head[:1] != b'{':
        return [{"kind": "asset_bad_magic", "severity": "high", "subject": name,
                 "detail": f"{rel} 文件头不是 JSON（{head!r}）⇒ .gltf 无法解析"}]
    return []


def _is_fine(url: str, skip_suffixes: tuple) -> bool:
    """需要本项核对（非空、非被 lod 覆盖的索引类后缀）。"""
    u = (url or "").strip().lower()
    if not u:
        return False
    return not u.split("?")[0].endswith(skip_suffixes)


@register_check("asset_integrity", scope="pipeline", order=27,
                title="模型资产引用完整性（404/空文件）", default_severity="high",
                module="模型资产 / 缩略图", route="/admin/models", entry="ModelList",
                description="核对上架模型引用的文件是否真在盘上且非空：主资产(spz/ply)、"
                            "缩略图 thumbnail_url、model_url_fallback。"
                            "覆盖卡片缩略图 404、主资产丢失/0 字节、fallback 失效等静默故障。",
                boundary="只读 stat 比对；不删任何文件、不改 model_url/thumbnail_url/fallback。")
def check_asset_integrity(ctx: Ctx) -> list:
    if not (ROOT / "backend" / "web3d.db").is_file():
        return []
    try:
        c = _db(True)
        c.row_factory = sqlite3.Row
        try:
            rows = c.execute(
                "select id, name, model_url, stream_url, thumbnail_url, model_url_fallback"
                " from models_3d where status in ('approved','published') limit 500").fetchall()
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001 —— 读不到库要如实"无法核对"，不能假绿
        return [{"kind": "cannot_verify", "severity": "medium", "subject": "asset_integrity",
                 "detail": f"无法读取 models_3d（{type(e).__name__}: {e}）⇒ 本项无法核对资产引用"}]
    out: list = []
    for r in rows:
        name = (r["name"] or r["id"])[:40]
        # 主资产：.json/.sog 交给 lod_integrity；这里核 .spz/.ply 等
        if _is_fine(r["model_url"], (".json",)):
            out += asset_issue_for(name, "model_url", asset_rel(r["model_url"]), "high")
            out += _mesh_magic_issue(name, r["model_url"])   # ★ 目录真假（ZIP冒充/截断）
        # stream_url：.json/.sog 交给 lod_integrity
        if _is_fine(r["stream_url"], (".json", ".sog")):
            out += asset_issue_for(name, "stream_url", asset_rel(r["stream_url"]), "high")
        # 缩略图 / 兜底：失效影响展示与容灾，中危
        out += asset_issue_for(name, "thumbnail_url", asset_rel(r["thumbnail_url"]), "medium")
        out += asset_issue_for(name, "model_url_fallback",
                               asset_rel(r["model_url_fallback"]), "medium")
        # ★ 2026-11-12：审核通过却没海报（旧数据，规则是后来加的）⇒ 前台是占位图，看着像半成品
        if not (r["thumbnail_url"] or "").strip():
            out.append({"kind": "thumbnail_missing", "severity": "medium", "subject": name,
                        "detail": "审核通过但缺海报（thumbnail_url 为空）⇒ 列表/前台显示占位图，建议补图"})
        if len(out) >= 40:
            break
    return out
