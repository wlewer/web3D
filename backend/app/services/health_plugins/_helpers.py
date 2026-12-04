# -*- coding: utf-8 -*-
"""插件共用工具（内部，非插件：以 `_` 开头不会被自动加载）。

这里放"纯函数"，便于脱离 DB/磁盘做单元测试（插件本身的 check 只负责取数 + 调用它们）。
所有判定都以**磁盘真实文件**为准，不轻信 metadata 里的标记位——这正是"检测真实性"的核心。
"""
import json
from pathlib import Path
from urllib.parse import unquote

from app.services.platform_health import ROOT

# SOG meta.json 里以这些键声明的数据文件，缺任何一个都会导致渲染缺数据（半成品）。
_SOG_KEY_FILES = ("means", "scales", "quats")


def static_rel(url: str):
    """把 /static-models/<rel> 解析成 models/<rel> 的绝对路径（非该形式返回 None）。"""
    if not url or "/static-models/" not in str(url):
        return None
    rel = unquote(str(url).split("/static-models/", 1)[1].split("?")[0])
    return ROOT / "models" / rel


def asset_rel(url: str):
    """把资产 url 解析为绝对路径：
      · /static-models/<rel>  → models/<rel>
      · /static/previews/<rel>→ previews/<rel>   （★ main.py:615 的挂载根是项目根 previews/，
                                                    不是 backend/static/previews —— 旧实现按
                                                    backend/static 找，文件其实在盘上也报"缺失"，
                                                    实测"草莓"= 假红，会让巡检永远黄灯）
      · /static/<rel>         → backend/static/<rel>
      · 其它（http/相对/空）  → None（外部资源不在本机核对范围）
    """
    if not url:
        return None
    u = unquote(str(url).split("?")[0])
    if "/static-models/" in u:
        return ROOT / "models" / u.split("/static-models/", 1)[1]
    if u.startswith("/static/previews/"):
        return ROOT / "previews" / u[len("/static/previews/"):]
    if u.startswith("/static/"):
        return ROOT / "backend" / "static" / u[len("/static/"):]
    return None


def asset_issue_for(name: str, field: str, path, severity: str = "high") -> list:
    """★ 纯函数（可单测）：核对单个资产引用是否真在盘上且非空。
      path=None（外部/不可解析）→ 不判；文件缺失 → asset_missing；0 字节 → asset_empty。
    只读 stat，不删不改。"""
    if path is None:
        return []
    p = Path(path)
    if not p.exists():
        return [{"kind": "asset_missing", "severity": severity, "subject": name,
                 "detail": f"{field} 指向的文件不存在（{p.name}）⇒ 前端会 404 / 卡片空白"}]
    if p.is_file() and p.stat().st_size == 0:
        return [{"kind": "asset_empty", "severity": severity, "subject": name,
                 "detail": f"{field} 文件为 0 字节（{p.name}）⇒ 加载失败/空白"}]
    return []


def collision_issue_for(name: str, url: str, col: dict, canonical_url: str = "") -> list:
    """★ 纯函数（可单测）：给定"标记有碰撞体"的 metadata.collision，判断产物是否**真的可用**。
      · has_collision=true 但 url 缺失/不可解析 → high（无法核对，绝不假绿）
      · scene.voxel.json/bin 不在盘上：
          - 若模型目录（canonical_url）里有产物 → medium「地址过期」（可复审回填，不用重建）
          - 若已人工决策「仅标注不可行走」(walk_disabled) → low（不影响标注，重建才恢复行走）
          - 否则 → high（前端 ?collision 404 / 走不动）
      · 产物存在但为 0 字节 → high（半成品/写盘中断）
      · walk_ok=false → medium（生成了但行走自检不达标，需重建）
    只读比对，不重建、不删产物。

    ★ 2026-11-23（用户实锤：一批「标记有碰撞体但产物缺失」的高危，实际产物在别的目录）：
      旧版只按 metadata.url 找文件，而 LOD 升级搬家后 url 没回填 ⇒ 一律报 high。
      现区分"地址过期"（medium，指到真实产物）与"真的没有"（high），避免长期红灯麻木。
    """
    out = []
    p = static_rel(url)
    if p is None:
        return [{"kind": "collision_product_unverifiable", "severity": "high", "subject": name,
                 "detail": f"标记有碰撞体但 url 缺失或不可解析（{url or '空'}）"
                           f"⇒ 无法核对产物，需重建或补全 url"}]
    d = p.parent if p.suffix else p
    js, bn = d / "scene.voxel.json", d / "scene.voxel.bin"
    missing = [x.name for x in (js, bn) if not x.is_file()]
    if missing:
        # ① 地址过期：metadata.url 指错目录，但模型自己的规范化目录里有产物
        if canonical_url:
            cp = static_rel(canonical_url)
            cd = (cp.parent if cp and cp.suffix else cp)
            if cd is not None and (cd / "scene.voxel.json").is_file() and (cd / "scene.voxel.bin").is_file():
                return [{"kind": "collision_url_stale", "severity": "medium", "subject": name,
                         "detail": f"metadata 里的碰撞体地址过期（{d.name} 无产物），实际产物在 {cd.name}"
                                   f"⇒ 行走可用；复审回填地址即可，无需重建"}]
        # ② 已决策「仅标注不可行走」：产物缺失不影响标注，不是故障
        _wd = col.get("walk_disabled")
        if isinstance(_wd, dict) and _wd.get("reason"):
            return [{"kind": "collision_product_missing_annotation_only", "severity": "low",
                     "subject": name,
                     "detail": f"已决策仅标注不可行走（{str(_wd.get('reason'))[:60]}）；产物不在盘上"
                               f"（{d.name}/{'、'.join(missing)}），不影响标注；如需行走再重建"}]
        return [{"kind": "collision_product_missing", "severity": "high", "subject": name,
                 "detail": f"标记有碰撞体但产物缺失（{d.name}/{'、'.join(missing)}）"
                           f"⇒ 前端 ?collision 会 404 / 进得去走不了，需重建"}]
    empty = [x.name for x in (js, bn) if x.is_file() and x.stat().st_size == 0]
    if empty:
        return [{"kind": "collision_product_empty", "severity": "high", "subject": name,
                 "detail": f"碰撞体产物为 0 字节（{d.name}/{'、'.join(empty)}）"
                           f"⇒ 写了空壳，前端碰撞不可用，需重建"}]
    # ★ 2026-11-06（《千年处州入画来》实锤）：记录 size_bytes=69,958B 而盘上 bin=32,756B
    #   —— 完成行自报 0.16m/11571 节点，现网却是 0.2m/3771 节点，且那次改写**没有任何日志留痕**
    #   （服务日志/runner 日志/碰撞任务日志三处都查不到）。⇒ "记录说的"与"引擎真正加载的"
    #   不是同一份产物时，面板数字与验收结论都会骗人，必须单独报出来。
    _sz = col.get("size_bytes")
    _real = bn.stat().st_size
    if isinstance(_sz, (int, float)) and _real and abs(_real - _sz) > max(4096, 0.1 * float(_sz)):
        out.append({"kind": "collision_size_mismatch", "severity": "medium", "subject": name,
                    "detail": f"记录体积 {int(_sz)}B 与盘上 scene.voxel.bin {_real}B 不一致"
                              f"（差 {abs(_real - int(_sz)) / 1024:.1f}KiB）"
                              f"⇒ 记录描述的不是当前生效产物（被后续写入或回退覆盖过），"
                              f"面板数字/验收结论都不可信，需重建以对齐"})
    if col.get("walk_ok") is False:
        iss = col.get("walk_issues") or []
        # ★ 2026-11-05（#97）：已经**人工决策**"该产物不开放行走"的，降为 low（信息级）。
        #   理由：这类产物会永久报 medium ⇒ 面板永远黄灯 ⇒ 人对告警麻木（真正的回归反而被淹）。
        #   决策必须落数据（collision.walk_disabled={reason,at}），不是靠"眼不见"。
        #   未标 decision 的仍按 medium 报（防新回归被静默）。
        wd = col.get("walk_disabled")
        if isinstance(wd, dict) and wd.get("reason"):
            # ★ 2026-11-10（布局/详情改进 L3）：详情禁止模板复读。
            #   同类记录原来 6 条详情完全一样（都只拼 wd.reason[:80]），且截断把关键数字切掉。
            #   这里补该对象**真实可核对**的差异化字段：决策日期 + 产物实际大小
            #   （+ 有 walk_metrics 时的网格跨度/体素），截断 80→200。
            reason = str(wd.get("reason") or "").strip()
            at = wd.get("at") or "未记日期"
            bits = []
            wm = col.get("walk_metrics") if isinstance(col.get("walk_metrics"), dict) else {}
            try:
                span = wm.get("grid_span")
                if isinstance(span, (list, tuple)) and len(span) >= 2:
                    sp = [float(x) for x in span[:3]] + [0.0] * (3 - len(span[:3]))
                    bits.append("网格跨度 %.1f×%.1f×%.1f m" % (sp[0], sp[1], sp[2]))
                vs = wm.get("voxel_size")
                if vs:
                    bits.append("体素 %.2f m" % float(vs))
            except Exception:  # noqa: BLE001 —— 指标缺失不影响主判定
                pass
            try:
                binp = d / "scene.voxel.bin"
                if binp.is_file():
                    bits.append("产物 %.2f MB" % (binp.stat().st_size / (1024 * 1024)))
            except Exception:  # noqa: BLE001
                pass
            extra = ("；" + "、".join(bits)) if bits else ""
            out.append({"kind": "collision_walk_disabled", "severity": "low", "subject": name,
                        "detail": f"已决策不开放行走：{reason[:200]}（决策于 {at}）{extra}"
                                  f"；碰撞体仍可用于飞行碰撞，建议保留飞行入口"})
        else:
            out.append({"kind": "collision_walk_bad", "severity": "medium", "subject": name,
                        "detail": "碰撞体已生成但行走自检不达标"
                                  + (f"：{str(iss[0])[:80]}" if iss else "") + " ⇒ 建议按当前朝向重建"})
    return out


def _sog_files(d: dict) -> list:
    """从 SOG meta.json 里收集所有被引用的数据文件名（means/scales/quats/sh0/shN 等）。"""
    files = []
    for k, v in d.items():
        if isinstance(v, dict) and isinstance(v.get("files"), list):
            files += [str(x) for x in v["files"] if isinstance(x, str)]
    return files


def _int0(v) -> int:
    try:
        return int(v)
    except (TypeError, ValueError):
        return 0


def stream_issue_for(name: str, url: str, path) -> list:
    """★ 纯函数（可单测）：核对"流式/模型入口"产物是否真能渲染——以磁盘真实文件为准。

      url ：model_url / stream_url 原值（用于报错信息）；path：已解析的绝对路径（可为 None）
      · 路径不可解析 / 文件缺失 → high（流式渲染直接失败 / 白屏）
      · .sog 二进制 → 大小 0 → medium
      · lod-meta.json → 解析失败 medium；counts 最细层点数≤0 或 filenames 引用文件缺失 → medium
      · SOG meta.json → 解析失败 medium；count≤0 或 means/scales/quats 数据文件缺失 → medium
    只读解析，不改任何文件。"""
    if path is None:
        return [{"kind": "stream_entry_unresolved", "severity": "high", "subject": name,
                 "detail": f"渲染入口 url 不可解析（{url or '空'}）⇒ 无法核对产物"}]
    path = Path(path)
    if not path.is_file():
        return [{"kind": "stream_entry_missing", "severity": "high", "subject": name,
                 "detail": f"渲染入口指向的文件不存在（{path.name}）⇒ 流式/模型加载会失败"}]

    suffix = path.suffix.lower()
    if suffix == ".sog":
        if path.stat().st_size == 0:
            return [{"kind": "sog_empty", "severity": "medium", "subject": name,
                     "detail": "SOG 文件为 0 字节（半成品）⇒ 渲染缺数据"}]
        return []

    if suffix != ".json":
        # .ply/.spz 等：存在即视为可用（内容校验成本高，交由对应渲染链路自检）
        return []

    try:
        d = json.loads(path.read_text(encoding="utf-8", errors="replace"))
    except Exception:  # noqa: BLE001
        return [{"kind": "stream_index_unreadable", "severity": "medium", "subject": name,
                 "detail": f"{path.name} 解析失败（可能损坏/截断）⇒ 索引不可用"}]
    if not isinstance(d, dict):
        return [{"kind": "stream_index_unreadable", "severity": "medium", "subject": name,
                 "detail": f"{path.name} 结构异常（非对象）⇒ 索引不可用"}]

    # lod-meta.json：counts 最细层点数 + filenames 引用的分块文件
    if path.name == "lod-meta.json":
        counts = d.get("counts") or []
        first = _int0(counts[0]) if counts else 0
        if first <= 0:
            return [{"kind": "lod_index_empty", "severity": "medium", "subject": name,
                     "detail": "lod-meta.json counts 缺失或最细层点数为 0 ⇒ 疑似半成品"}]
        fns = [str(x) for x in (d.get("filenames") or []) if isinstance(x, str)]
        miss = [f for f in fns if not (path.parent / f).exists()]
        if miss:
            return [{"kind": "lod_chunks_missing", "severity": "medium", "subject": name,
                     "detail": f"lod-meta.json 引用的 {len(miss)}/{len(fns)} 个分块文件缺失"
                               f"（如 {miss[0]}）⇒ 流式加载会缺块"}]
        return []

    # SOG 单文件 meta.json：count + means/scales/quats 等数据文件
    count = _int0(d.get("count"))
    if count <= 0:
        return [{"kind": "sog_meta_empty", "severity": "medium", "subject": name,
                 "detail": "meta.json count 缺失或为 0 ⇒ 疑似半成品，渲染无点"}]
    refs = _sog_files(d)
    miss = [f for f in refs if not (path.parent / f).exists()]
    if miss:
        return [{"kind": "sog_data_missing", "severity": "medium", "subject": name,
                 "detail": f"meta.json 引用的 {len(miss)}/{len(refs)} 个数据文件缺失"
                           f"（如 {miss[0]}）⇒ 渲染缺属性/白屏"}]
    return []
