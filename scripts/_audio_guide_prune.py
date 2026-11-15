"""
语音导览 —— **孤儿 MP3 清理**（设计方案 §8.2-5 列出的 P1 可选项）
==================================================================
内容寻址缓存天然全局去重，但**文本废弃后旧 MP3 会永留**。设计采纳的策略是
「默认不清理 + 提供按 mtime 淘汰的可选脚本」。

★ 安全默认值：**dry-run**（只报告，不删任何文件）。必须显式 `--apply` 才真删。
★ 保留 N 天内（默认 30 天）的产物 —— 刚删除的场景如果短期内恢复，音频还在。
★ 只删 `backend/static/audio-guide/*.mp3`，绝不触碰目录外的任何文件；
  顺带报告并清理残留的 `.tmp`（原子写中断的半成品，删它没有风险）。

用法（cd backend）：
    ../.venv312/Scripts/python.exe ../scripts/_audio_guide_prune.py            # 只看不还删
    ../.venv312/Scripts/python.exe ../scripts/_audio_guide_prune.py --apply    # 真删
    ../.venv312/Scripts/python.exe ../scripts/_audio_guide_prune.py --days 60 --apply
"""
import argparse
import os
import sys
import time
from pathlib import Path

sys.path.insert(0, os.path.abspath("."))

from app.services.audio_guide import audio_dir  # noqa: E402


def main() -> int:
    ap = argparse.ArgumentParser(description="语音导览缓存清理（默认 dry-run）")
    ap.add_argument("--days", type=int, default=30, help="保留最近 N 天内的音频（默认 30）")
    ap.add_argument("--apply", action="store_true", help="真正删除（默认只报告）")
    args = ap.parse_args()

    directory: Path = audio_dir()
    if not directory.exists():
        print(f"❌ 目录不存在：{directory}")
        return 1

    cutoff = time.time() - args.days * 86400
    mp3s = sorted(directory.glob("*.mp3"))
    tmps = sorted(directory.glob("*.tmp"))
    total = sum(f.stat().st_size for f in mp3s)

    stale = [f for f in mp3s if f.stat().st_mtime < cutoff]
    stale_bytes = sum(f.stat().st_size for f in stale)

    print(f"▶ 目录：{directory}")
    print(f"  MP3 总数 {len(mp3s)} 个，合计 {total/1024/1024:.2f} MB")
    print(f"  超过 {args.days} 天未命中（候选清理）：{len(stale)} 个，{stale_bytes/1024/1024:.2f} MB")
    print(f"  残留 .tmp：{len(tmps)} 个（原子写中断的半成品，可直接删）")
    for f in stale[:10]:
        age = (time.time() - f.stat().st_mtime) / 86400
        print(f"    · {f.name}  {f.stat().st_size/1024:.0f} KB  {age:.0f} 天前")
    if len(stale) > 10:
        print(f"    … 另外 {len(stale)-10} 个")

    if not args.apply:
        print("\n[dry-run] 未删除任何文件；加 --apply 才会真删。")
        return 0

    removed = 0
    for f in stale + tmps:
        try:
            f.unlink()
            removed += 1
        except OSError as exc:
            print(f"  ⚠️ 删除失败 {f.name}：{exc}")
    print(f"\n✅ 已删除 {removed} 个文件（释放 {(stale_bytes + sum(f.stat().st_size for f in tmps if f.exists()))/1024/1024:.2f} MB 左右）")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
