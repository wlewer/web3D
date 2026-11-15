# -*- coding: utf-8 -*-
"""插件：流式/LOD 产物完整性（pipeline）。

核对**真正用于渲染的入口**（stream_url 优先，回退 model_url）产物是否可用：
文件存在、索引可解析、点数>0、以及引用的分块/数据文件是否都在盘上。

为什么重要：前端 viewer 走的是 stream_url（SOG meta.json / lod-meta.json / .sog），
只核 model_url 会漏掉绝大多数流式模型（本项目 198 条 stream_url 中仅 27 条是 lod-meta），
导致"索引丢了/分块缺了"这类白屏故障在巡检里看不出来。
"""
import sqlite3

from app.services.platform_health import register_check, Ctx, ROOT, _db
from ._helpers import static_rel, stream_issue_for


@register_check("lod_integrity", scope="pipeline", order=26,
                title="流式/LOD 产物完整性", default_severity="high", module="LOD / 流式产物",
                route="/admin/settings/model-convert", entry="ModelConvertPage",
                description="核对渲染入口（stream_url/model_url）指向的产物：文件是否真在盘上、"
                            "索引是否可解析、点数>0、引用的分块/数据文件是否齐全"
                            "（覆盖半成品/索引丢失/缺块导致的白屏，对应 #21 那类点数倒挂回归）。",
                boundary="只读解析索引与分块文件；不自动重建、不改产物、不改 model_url/stream_url。")
def check_lod_integrity(ctx: Ctx) -> list:
    if not (ROOT / "backend" / "web3d.db").is_file():
        return []
    out: list = []
    try:
        c = _db(True)
        c.row_factory = sqlite3.Row
        try:
            rows = c.execute(
                "select id, name, model_url, stream_url from models_3d"
                " where status in ('approved','published')"
                "   and ((stream_url is not null and stream_url != '')"
                "        or model_url like '%lod-meta.json%') limit 400").fetchall()
        finally:
            c.close()
    except Exception as e:  # noqa: BLE001 —— 读不到库要如实"无法核对"，不能假绿
        return [{"kind": "cannot_verify", "severity": "medium", "subject": "lod_integrity",
                 "detail": f"无法读取 models_3d（{type(e).__name__}: {e}）⇒ 本项无法核对流式产物"}]
    for r in rows:
        url = (r["stream_url"] or r["model_url"] or "").strip()
        # 只有索引/流式入口才在本检查范围内（纯 .ply/.spz 资产存在性由其它检查/渲染链路负责）
        if not url.endswith((".json", ".sog")):
            continue
        out += stream_issue_for((r["name"] or r["id"])[:40], url, static_rel(url))
        if len(out) >= 25:
            break
    return out
