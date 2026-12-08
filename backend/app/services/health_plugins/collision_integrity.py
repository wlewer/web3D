# -*- coding: utf-8 -*-
"""插件：碰撞体产物完整性（pipeline）。核对"标记有碰撞体"的模型产物是否真在盘上、行走自检是否达标。"""
import json
import sqlite3

from loguru import logger

from app.services.platform_health import register_check, Ctx, ROOT, _db
from ._helpers import collision_issue_for


@register_check("collision_integrity", scope="pipeline", order=25,
                title="碰撞体产物完整性", default_severity="high", module="模型转换 / 碰撞",
                route="/admin/settings/model-convert", entry="ModelConvertPage",
                description="核对「标记有碰撞体」的模型：产物文件是否真在盘上、行走自检是否达标"
                            "（覆盖本项目最常见的静默故障：生成了但走不动 / 产物丢失）。",
                boundary="只读比对文件与 metadata；不自动重建、不删任何产物、不改 model_url。")
def check_collision_integrity(ctx: Ctx) -> list:
    if not (ROOT / "backend" / "web3d.db").is_file():
        return []
    out: list = []
    try:
        c = _db(True)
        c.row_factory = sqlite3.Row
        try:
            rows = c.execute(
                "select id, name, model_url, metadata_json from models_3d"
                " where status in ('approved','published')"
                "   and metadata_json like '%has_collision%' limit 400").fetchall()
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001 —— 读不到库要如实"无法核对"，不能假绿
        return [{"kind": "cannot_verify", "severity": "medium", "subject": "collision_integrity",
                 "detail": f"无法读取 models_3d（{type(e).__name__}: {e}）⇒ 本项无法核对碰撞产物"}]
    for r in rows:
        try:
            meta = json.loads(r["metadata_json"] or "{}")
        except Exception:  # noqa: BLE001
            continue
        col = meta.get("collision") if isinstance(meta.get("collision"), dict) else None
        if not col or not col.get("has_collision"):
            continue
        # ★ 2026-11-23：把"模型自己目录里的产物地址"一并交给判定，用来区分
        #   「metadata.url 过期但产物就在模型目录」（中等，复审回填即可）与「真缺失」（高）。
        _canon = ""
        try:
            from app.utils.model_path import detect_collision_url, resolve_collision_dir
            _rel = resolve_collision_dir(r["id"], r["model_url"] or "")
            _canon = (detect_collision_url(_rel) or "") if _rel else ""
        except Exception:  # noqa: BLE001 —— 解析失败就按原样判，绝不假绿
            _canon = ""
        out += collision_issue_for((r["name"] or r["id"])[:40],
                                   col.get("url") or r["model_url"] or "", col,
                                   canonical_url=_canon)
        if len(out) >= 25:
            break

    # ★ 2026-11-06：反向盲区——盘上有 scene.voxel.json，但库里没有 collision 块（老批次产物）。
    #   viewer 会按盘上产物启用碰撞与行走，可库里没有 walk_ok 判定 ⇒ 前端拿不到"不可行走"的标注。
    #   这里只如实列出（low），指向"手动重建/复审回填"，不自动写库、不动产物。
    try:
        from app.utils.model_path import get_models_root, resolve_collision_dir
        root = get_models_root()
        cc = _db(True)
        cc.row_factory = sqlite3.Row
        try:
            orows = cc.execute(
                "select id, name, model_url, metadata_json from models_3d"
                " where status in ('approved','published') limit 500").fetchall()
        finally:
            cc.close()
        missing = []
        for r in orows:
            try:
                meta = json.loads(r["metadata_json"] or "{}")
            except Exception:  # noqa: BLE001
                meta = {}
            col = meta.get("collision") if isinstance(meta.get("collision"), dict) else None
            if col and col.get("has_collision"):
                continue
            rel = resolve_collision_dir(r["id"], r["model_url"] or "")
            if rel and (root / rel / "scene.voxel.json").exists():
                missing.append((r["name"] or r["id"])[:40])
            if len(missing) >= 20:
                break
        if missing:
            out.append({
                "kind": "collision_meta_missing", "severity": "low", "subject": "collision",
                "detail": f"{len(missing)} 个模型盘上有碰撞产物但库里无判定（viewer 会当可碰、"
                          f"前端拿不到不可行走标注）：{'、'.join(missing[:8])}"
                          f" ⇒ 待手动重建或复审回填（scripts/ops_audit_walk_products.py 可列全）",
            })
    except Exception as _e:  # noqa: BLE001 —— 探测失败不下结论（宁可漏报不误报）
        logger.debug(f"[health] 碰撞产物反向探测未完成（本项可能漏报）: {type(_e).__name__}: {_e}")
    return out
