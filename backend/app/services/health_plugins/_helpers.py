# -*- coding: utf-8 -*-
"""插件共用工具（内部，非插件：以 `_` 开头不会被自动加载）。

这里放"纯函数"，便于脱离 DB/磁盘做单元测试（插件本身的 check 只负责取数 + 调用它们）。
"""
import json
from pathlib import Path
from urllib.parse import unquote

from app.services.platform_health import ROOT


def static_rel(url: str):
    """把 /static-models/<rel> 解析成 models/<rel> 的绝对路径（非该形式返回 None）。"""
    if not url or "/static-models/" not in str(url):
        return None
    rel = unquote(str(url).split("/static-models/", 1)[1].split("?")[0])
    return ROOT / "models" / rel


def collision_issue_for(name: str, url: str, col: dict) -> list:
    """★ 纯函数（可单测）：给定"标记有碰撞体"的 metadata.collision，判断产物是否真的可用。
      · has_collision=true 但 scene.voxel.json/bin 不在盘上 → high（前端 ?collision 404 / 走不动）
      · walk_ok=false → medium（生成了但行走自检不达标，需重建）
    只读比对，不重建、不删产物。"""
    out = []
    p = static_rel(url)
    if p is not None:
        d = p.parent if p.suffix else p
        if not (d / "scene.voxel.json").is_file() or not (d / "scene.voxel.bin").is_file():
            out.append({"kind": "collision_product_missing", "severity": "high", "subject": name,
                        "detail": f"标记有碰撞体但产物缺失（{d.name}/scene.voxel.{{json,bin}}）"
                                  f"⇒ 前端 ?collision 会 404 / 进得去走不了，需重建"})
            return out
    if col.get("walk_ok") is False:
        iss = col.get("walk_issues") or []
        out.append({"kind": "collision_walk_bad", "severity": "medium", "subject": name,
                    "detail": "碰撞体已生成但行走自检不达标"
                              + (f"：{str(iss[0])[:80]}" if iss else "") + " ⇒ 建议按当前朝向重建"})
    return out


def lod_issue_for(name: str, meta_path: Path) -> list:
    """★ 纯函数（可单测）：给定 lod-meta.json 路径，核对索引是否可用。
      · 文件缺失 → high（流式渲染直接失败）
      · 解析失败 / counts 缺失或最细层点数≤0 → medium（疑似半成品，对应 #21 那类回归）"""
    if meta_path is None or not meta_path.is_file():
        return [{"kind": "lod_index_missing", "severity": "high", "subject": name,
                 "detail": "model_url 指向 lod-meta.json 但文件不存在 ⇒ 流式渲染会失败"}]
    try:
        d = json.loads(meta_path.read_text(encoding="utf-8", errors="replace"))
    except Exception:  # noqa: BLE001
        return [{"kind": "lod_index_unreadable", "severity": "medium", "subject": name,
                 "detail": "lod-meta.json 解析失败（可能损坏）"}]
    counts = d.get("counts") or (d.get("tree") or {}).get("lods") or []
    try:
        first = int(counts[0]) if counts else 0
    except (TypeError, ValueError, IndexError):
        first = 0
    if first <= 0:
        return [{"kind": "lod_index_empty", "severity": "medium", "subject": name,
                 "detail": "lod-meta.json counts 缺失或最细层点数为 0 ⇒ 疑似半成品"}]
    return []
