# -*- coding: utf-8 -*-
"""插件：封面文件「扩展名 vs 内容」一致性（pipeline）。

★ 2026-11-05（#66 防复发）：历史上保存端无视 dataURL 的 MIME，一律写 `{id}_thumb.jpg`，
  而老客户端发 PNG ⇒ 实测 272 张封面里 **234 张是「PNG 字节 + .jpg 扩展名」**（162MB，占 98%）。
  浏览器能嗅探显示，但 Content-Type 与内容不符、体积约 9 倍 —— 属"看起来正常"的静默故障。
  保存端已修复（按内容规范化 JPEG），本项负责**盯住回归**：扫描 covers 目录，若再出现
  "非 JPEG 字节却叫 .jpg"，立即报出来。

只读：仅读每个文件的前 8 字节判魔数，不改/不删/不转码。
"""
import pathlib

from app.services.platform_health import register_check, Ctx, ROOT

_COVERS = ROOT / "backend" / "static" / "covers"
_JPEG_MAGIC = b"\xff\xd8"
_PNG_MAGIC = b"\x89PNG"


def scan_cover_formats(covers_dir: pathlib.Path, limit: int = 4000) -> dict:
    """纯函数：返回 {total, mismatch:[(name,'png'|'other')], ...}。不抛异常。"""
    res = {"total": 0, "mismatch": [], "missing_dir": False}
    try:
        if not covers_dir.is_dir():
            res["missing_dir"] = True
            return res
        for i, f in enumerate(sorted(covers_dir.glob("*.jpg"))):
            if i >= limit:
                break
            res["total"] += 1
            try:
                head = f.open("rb").read(8)
            except OSError:
                continue
            if head[:2] == _JPEG_MAGIC:
                continue
            kind = "png" if head[:4] == _PNG_MAGIC else "other"
            res["mismatch"].append((f.name, kind))
    except Exception:  # noqa: BLE001 —— 扫描失败不拖垮巡检
        pass
    return res


@register_check("cover_format", scope="pipeline", order=28,
                title="封面扩展名与内容一致性", default_severity="medium",
                module="模型资产 / 缩略图", route="/admin/models", entry="ModelList",
                description="扫描 backend/static/covers/*.jpg：要求前两字节是 JPEG 魔数（FF D8）。"
                            "出现「PNG 字节 + .jpg 扩展名」即报（历史事故：234/272 张，体积 9 倍）。",
                boundary="只读读每个文件前 8 字节；不修改、不转码、不删除任何封面。")
def check_cover_format(ctx: Ctx) -> list:
    r = scan_cover_formats(_COVERS)
    if r.get("missing_dir"):
        return [{"kind": "cover_dir_missing", "severity": "low", "subject": "covers",
                 "detail": f"封面目录不存在：{_COVERS}（无封面或部署路径不同）"}]
    bad = r.get("mismatch") or []
    if not bad:
        return []
    names = "、".join(f"{n}({k})" for n, k in bad[:5])
    return [{"kind": "cover_format_mismatch", "severity": "medium", "subject": "covers",
             "detail": f"{len(bad)}/{r.get('total')} 张封面的扩展名与内容不符（如 {names}）"
                       f" ⇒ Content-Type 与实际不符、体积偏大；用 scripts/ops_fix_cover_format.py 修复"}]
