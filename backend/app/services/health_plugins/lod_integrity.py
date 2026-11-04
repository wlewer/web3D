# -*- coding: utf-8 -*-
"""插件：LOD 产物完整性（pipeline）。核对 lod-meta.json 是否存在、可解析、最细层点数>0。"""
import sqlite3

from app.services.platform_health import register_check, Ctx, ROOT, _db
from ._helpers import static_rel, lod_issue_for


@register_check("lod_integrity", scope="pipeline", order=26,
                title="LOD 产物完整性", default_severity="high", module="LOD 产物",
                route="/admin/settings/model-convert", entry="ModelConvertPage",
                description="核对 lod-meta.json 是否存在、可解析、最细层点数>0"
                            "（覆盖半成品/索引丢失导致的流式渲染异常，对应 #21 那类点数倒挂回归）。",
                boundary="只读解析索引文件；不自动重建、不改产物。")
def check_lod_integrity(ctx: Ctx) -> list:
    if not (ROOT / "backend" / "web3d.db").is_file():
        return []
    out: list = []
    try:
        c = _db(True)
        c.row_factory = sqlite3.Row
        try:
            rows = c.execute(
                "select id, name, model_url from models_3d"
                " where status in ('approved','published')"
                "   and model_url like '%lod-meta.json%' limit 400").fetchall()
        finally:
            c.close()
    except Exception:  # noqa: BLE001
        return []
    for r in rows:
        out += lod_issue_for((r["name"] or r["id"])[:40], static_rel(r["model_url"] or ""))
        if len(out) >= 25:
            break
    return out
