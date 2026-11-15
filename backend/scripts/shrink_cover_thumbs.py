#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""封面海报瘦身（#66）：把「PNG 字节 + .jpg 扩展名」的历史海报重编码为真正的 JPEG。

背景（2026-11-03 实测）：viewer 侧截图曾直接 `toDataURL('image/png')` 上传，
backend/static/covers 的 260 张 `*_thumb.jpg` 里 234 张其实是 PNG 流，
中位 420KB、最大 2.08MB、合计 162.4MB ⇒ 画廊一页 24 张卡 ≈ 10MB 图片。
截图编码已在源头改为 JPEG(最长边 1024, q0.85)，本脚本只处理**历史存量**。

安全边界：
- 只动 backend/static/covers/*_thumb.jpg，且只动「文件头是 PNG」的那些（真 JPEG 跳过）；
- 不碰模型源文件（.ply/.sog/.spz…）、不碰 DB、不删任何文件（原地覆盖字节）；
- 幂等：跑完再跑一遍不会重复压缩（已转 JPEG 的直接跳过）；
- --dry-run 只报数不写盘。

用法：
  py backend/scripts/shrink_cover_thumbs.py --dry-run
  py backend/scripts/shrink_cover_thumbs.py
"""
import argparse
import io
import sys
from pathlib import Path

from PIL import Image

COVERS = Path(__file__).resolve().parents[2] / "backend" / "static" / "covers"
MAX_EDGE = 1024          # 与 viewer 侧新截图口径一致
QUALITY = 85


def shrink(data: bytes) -> bytes:
    im = Image.open(io.BytesIO(data))
    im.load()
    if im.mode != "RGB":
        im = im.convert("RGB")          # 历史海报 alpha 恒为 255，去通道不影响画面
    w, h = im.size
    s = min(1.0, MAX_EDGE / max(w, h))
    if s < 1.0:
        im = im.resize((max(1, round(w * s)), max(1, round(h * s))), Image.LANCZOS)
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=QUALITY, optimize=True)
    return buf.getvalue()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dry-run", action="store_true", help="只统计不写盘")
    args = ap.parse_args()

    if not COVERS.is_dir():
        print(f"目录不存在: {COVERS}")
        return 1

    done = skipped = 0
    before = after = 0
    for p in sorted(COVERS.glob("*_thumb.jpg")):
        raw = p.read_bytes()
        if raw[:4] != b"\x89PNG":
            skipped += 1                 # 已是 JPEG（或不是图片），不动
            continue
        try:
            new = shrink(raw)
        except Exception as e:           # noqa: BLE001
            print(f"跳过 {p.name}: {e}")
            skipped += 1
            continue
        if len(new) >= len(raw):
            skipped += 1                 # 压不动就别越压越糊
            continue
        before += len(raw)
        after += len(new)
        done += 1
        if not args.dry_run:
            tmp = p.with_suffix(".jpg.tmp")
            tmp.write_bytes(new)
            tmp.replace(p)               # 原子替换，避免半写文件被浏览器缓存

    tag = "（dry-run 未写盘）" if args.dry_run else ""
    print(f"转换 {done} 张，跳过 {skipped} 张{tag}")
    if before:
        print(f"体积 {before / 2**20:.1f}MB → {after / 2**20:.1f}MB（降 {100 * (1 - after / before):.0f}%）")
    return 0


if __name__ == "__main__":
    sys.exit(main())
