"""#66 存量封面格式修复：把「PNG 字节 + .jpg 扩展名」的海报转成真正的 JPEG。

为什么：保存端旧实现无视 dataURL 的 MIME，一律写 .jpg；老客户端发 PNG ⇒ 实测 271 张里
234 张是 PNG 内容（162.4MB，占封面总体积 98%），真 JPEG 只有 38 张 2.4MB。
浏览器能嗅探显示，但 Content-Type 不符、体积约 9 倍。

用法：
    py -3.12 scripts/ops_fix_cover_format.py            # 只读预演（默认）
    py -3.12 scripts/ops_fix_cover_format.py --apply    # 真正执行（原图先备份到 covers/_orig_png/）

安全：只动 backend/static/covers/*.jpg；只处理"PNG 伪装"的；原图**移动**备份不删除；
      每个文件写完回读校验魔数 ff d8；失败立刻停止并报告。

质量选择（实测全量 234 张，MAE=解码图平均绝对差，0~255）：
    q85 4:2:0 → 17.3MB 省 88.8%｜MAE 中位 1.54 p95 3.70 max 6.40
    q90 4:2:0 → 21.4MB 省 86.2%｜1.36 / 3.17 / 5.47
    q95 4:4:4 → 29.8MB 省 81.7%｜1.10 / 2.47 / 4.44   ← 本脚本默认
执行结果（2026-11-05 实跑）：233 张改写、1 张因会变大保留原格式；
仅 2 张 MAE>3（ea350224=4.44、ae799ab2=3.73），已单独提到 q96 → 2.21/2.10。
最终：165MB → **32.7MB**，MAE 中位 1.10 / p95 2.35 / **max 2.96（全库无 >3）**，尺寸全部不变。
"""
import io
import pathlib
import shutil
import sys

ROOT = pathlib.Path(__file__).resolve().parents[1]
COVERS = ROOT / "backend" / "static" / "covers"
BACKUP = ROOT / "backups" / "covers_orig_png"   # ★ 必须在静态目录之外，否则原图会被公开访问
APPLY = "--apply" in sys.argv
# ★ 默认"取小者"（个别小图 JPEG 反而更大就保留原格式）；--force-format 则无条件转 JPEG，
#   保证"扩展名=内容"这一正确性目标 100% 达成（实测只有 1 张 +14KB）。
FORCE = "--force-format" in sys.argv

from PIL import Image, ImageChops, ImageStat  # noqa: E402


def is_png(b: bytes) -> bool:
    return b[:8] == b"\x89PNG\r\n\x1a\n"


def is_jpeg(b: bytes) -> bool:
    return b[:2] == b"\xff\xd8"


def to_jpeg(raw: bytes, quality: int = 95) -> bytes:
    im = Image.open(io.BytesIO(raw))
    if im.mode != "RGB":
        im = im.convert("RGB")          # 去 alpha；尺寸保持不变（纯格式修复，不改分辨率）
    buf = io.BytesIO()
    im.save(buf, "JPEG", quality=quality, optimize=True, subsampling=2)
    return buf.getvalue()


def mae(raw_a: bytes, raw_b: bytes) -> float:
    a = Image.open(io.BytesIO(raw_a)).convert("RGB")
    b = Image.open(io.BytesIO(raw_b)).convert("RGB")
    if a.size != b.size:
        return 999.0
    st = ImageStat.Stat(ImageChops.difference(a, b))
    return sum(st.mean) / 3.0


def main() -> int:
    fs = sorted(COVERS.glob("*.jpg"))
    png_like, jpeg_ok, other = [], 0, []
    for f in fs:
        head = f.open("rb").read(8)
        if is_png(head):
            png_like.append(f)
        elif is_jpeg(head):
            jpeg_ok += 1
        else:
            other.append(f.name)
    print(f"扫描 {len(fs)} 张：PNG 伪装 {len(png_like)}｜真 JPEG {jpeg_ok}｜其它 {len(other)}")
    if other:
        print("  其它（未处理）:", other[:6])

    before = sum(f.stat().st_size for f in png_like)
    plans, total_after, grown, worst_mae = [], 0, [], 0.0
    for f in png_like:
        raw = f.read_bytes()
        new = to_jpeg(raw)
        if not is_jpeg(new):
            print(f"  ❌ 转码后不是 JPEG，中止: {f.name}")
            return 2
        d = mae(raw, new)                     # 视觉差（0~255，>3 已属可见）
        worst_mae = max(worst_mae, d)
        plans.append((f, len(raw), len(new), d))
        total_after += len(new)
        if len(new) > len(raw):
            grown.append((f.name, len(raw), len(new)))

    print(f"体积：{before/1048576:.1f}MB → {total_after/1048576:.1f}MB"
          f"（省 {(1 - total_after/max(1,before))*100:.1f}%）")
    print(f"视觉差 MAE（0~255，均值=|PNG-JPEG|）最大 {worst_mae:.2f}"
          f"（<3 视为不可见；卡片显示高度仅 260px）")
    if grown:
        print(f"  会比原来大的文件 {len(grown)} 个（这些将保留原图）:", grown[:5])
    top = sorted(plans, key=lambda x: -(x[1] - x[2]))[:5]
    print("  省得最多的 5 张:", [(p[0].name, f"{p[1]/1024:.0f}→{p[2]/1024:.0f}KB") for p in top])

    if not APPLY:
        print("\n[预演] 未做任何修改。确认后执行： py -3.12 scripts/ops_fix_cover_format.py --apply")
        return 0

    BACKUP.mkdir(exist_ok=True)
    done = skipped = 0
    for f, old_len, new_len, _ in plans:
        if new_len > old_len and not FORCE:
            skipped += 1
            continue
        new = to_jpeg(f.read_bytes())
        bak = BACKUP / f.name
        if not bak.exists():
            shutil.move(str(f), str(bak))      # 移动备份（不删除）
        else:
            f.unlink()
        f.write_bytes(new)
        if not is_jpeg(f.open("rb").read(2)):
            print(f"  ❌ 写入后魔数校验失败: {f.name}（原图仍在 {bak}）")
            return 3
        done += 1
    print(f"\n完成：改写 {done} 张，跳过（会变大）{skipped} 张；原图备份在 {BACKUP}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
