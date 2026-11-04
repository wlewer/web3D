# -*- coding: utf-8 -*-
"""业务侧巡检插件示例（演示"任何模块都能注册自己的检查项"）。

约定：本文件在 platform_health 末尾被自动 import；任何模块也可以用同样方式
`from app.services.platform_health import register_check` 注册检查项 —— 后台
「平台健康」页会自动列出（scope/title/fixable），无需改页面或路由。

这里的两个示例都是**真实依赖**：缺了它们，视频抽帧 / LOD 与碰撞转换会直接不可用。
"""
import json
import shutil
import sqlite3
from pathlib import Path
from urllib.parse import unquote

from app.services.platform_health import register_check, Ctx, ROOT, _db

_LOCAL_CLI = ROOT / "node_modules" / "@playcanvas" / "splat-transform" / "bin" / "cli.mjs"


def _static_rel(url: str):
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
    p = _static_rel(url)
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
    except Exception:  # noqa: BLE001
        return []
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
        out += lod_issue_for((r["name"] or r["id"])[:40], _static_rel(r["model_url"] or ""))
        if len(out) >= 25:
            break
    return out


@register_check("dependency_splat_transform", scope="pipeline", order=70,
                title="依赖：splat-transform CLI（LOD/碰撞）", default_severity="high",
                module="LOD / 碰撞", route="/admin/settings/model-convert", entry="ModelConvertPage",
                description="确认 LOD 转换 / 碰撞体素化所需的 splat-transform 可用"
                            "（全局 CLI 或仓库 node_modules 内的 cli.mjs，与运行时选择一致）。",
                boundary="只检测可用性，不自动安装依赖（装包属外部变更，需人工确认）。")
def check_splat_cli(ctx: Ctx) -> list:
    # ★ 与 model_convert._splat_transform_cmd 的真实来源对齐：全局 PATH **或** 仓库内
    #   node_modules 的 cli.mjs 任一可用即算就绪。旧实现只查 shutil.which ⇒ 装了本地
    #   依赖但没全局命令时会**误报缺失**（无端红灯），这里修正该误报。
    global_ok = bool(shutil.which("splat-transform.cmd") or shutil.which("splat-transform"))
    if global_ok or _LOCAL_CLI.is_file():
        return []
    return [{"kind": "dependency_missing", "severity": "high", "subject": "splat-transform",
             "detail": "找不到 splat-transform（全局 PATH 与仓库 node_modules 均无），"
                       "LOD 转换 / 碰撞体素化都会失败；安装：npm i @playcanvas/splat-transform"}]


@register_check("dependency_opencv", scope="media", order=80, title="依赖：opencv（视频抽帧）",
                default_severity="high", module="视频抽帧",
                route="/admin/media/video-imgs", entry="VideoToImgsPage",
                description="抽帧真正依赖 cv2.VideoCapture（media.py）；import 失败则视频抽帧不可用。",
                boundary="ffmpeg 仅个别冷门容器需要，不作硬依赖（避免误报）；只检测不安装。")
def check_opencv(ctx: Ctx) -> list:
    """抽帧真正依赖 cv2.VideoCapture（media.py:123）；ffmpeg 只在个别冷门容器才需要，
    不作为硬依赖（避免误报）。"""
    try:
        import cv2  # noqa: F401
        return []
    except Exception as e:  # noqa: BLE001
        return [{"kind": "dependency_missing", "severity": "high", "subject": "opencv-python",
                 "detail": f"import cv2 失败（视频抽帧不可用）：{type(e).__name__}: {e}"}]
