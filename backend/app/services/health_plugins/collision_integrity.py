# -*- coding: utf-8 -*-
"""插件：碰撞体产物完整性（pipeline）。核对"标记有碰撞体"的模型产物是否真在盘上、行走自检是否达标。"""
import json
import sqlite3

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
        out += collision_issue_for((r["name"] or r["id"])[:40],
                                   col.get("url") or r["model_url"] or "", col)
        if len(out) >= 25:
            break
    return out
