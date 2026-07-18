#!/usr/bin/env python3
"""
清理全黑 thumbnail + 重新生成

检测 backend/static/covers/ 下所有 _thumb.jpg：
  1. 如果平均亮度 < 8（接近全黑）→ 删除文件 + 清空数据库 thumbnail_url + camera_params
  2. 输出统计报告

用法：
  python scripts/cleanup-black-thumbnails.py            # 仅报告，不删除
  python scripts/cleanup-black-thumbnails.py --delete   # 删除黑图 + 清空 DB
"""
import sys
import os
import sqlite3
from pathlib import Path
from PIL import Image
import argparse

# 项目根目录
ROOT = Path(__file__).resolve().parent.parent
COVERS_DIR = ROOT / 'backend' / 'static' / 'covers'
# DB 路径（SQLite 默认，PostgreSQL 需要改用 SQLAlchemy）
DB_PATH = ROOT / 'backend' / 'web3d.db'


def is_black_image(jpg_path: Path) -> bool:
    """检查图片是否全黑（亮度 < 8）"""
    try:
        im = Image.open(jpg_path).convert('RGB')
        # 采样中央 100x100 区域
        cx, cy = im.width // 2, im.height // 2
        box = (max(0, cx - 50), max(0, cy - 50), min(im.width, cx + 50), min(im.height, cy + 50))
        crop = im.crop(box)
        pixels = list(crop.getdata())
        if not pixels:
            return True
        avg = sum(sum(p) for p in pixels) / (len(pixels) * 3)
        return avg < 8
    except Exception as e:
        print(f"  ⚠️  无法读取 {jpg_path.name}: {e}")
        return False


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--delete', action='store_true', help='删除黑图 + 清空 DB 字段')
    args = parser.parse_args()

    if not COVERS_DIR.exists():
        print(f"❌ 目录不存在: {COVERS_DIR}")
        return 1

    files = sorted(COVERS_DIR.glob('*_thumb.jpg'))
    print(f"📁 扫描 {COVERS_DIR}")
    print(f"📊 共 {len(files)} 个 thumbnail 文件")
    print()

    black_files = []
    good_files = []

    for f in files:
        if is_black_image(f):
            black_files.append(f)
        else:
            good_files.append(f)

    print(f"✅ 正常: {len(good_files)} 张")
    print(f"❌ 黑底: {len(black_files)} 张")
    print()

    if black_files:
        print("黑底文件列表:")
        for f in black_files:
            size_kb = f.stat().st_size / 1024
            print(f"  - {f.name}  ({size_kb:.1f} KB)")

    if not args.delete:
        print()
        print("🔍 仅报告模式，未删除任何文件")
        print("   如需清理，请执行: python scripts/cleanup-black-thumbnails.py --delete")
        return 0

    # 删除黑图
    print()
    print("🗑️  正在删除黑图...")
    for f in black_files:
        f.unlink()
        print(f"  - 已删除 {f.name}")

    # 清空 DB 中对应的 thumbnail_url 和 camera_params
    if DB_PATH.exists():
        print()
        print("🗄️  正在清空 SQLite 数据库中的对应字段...")
        try:
            conn = sqlite3.connect(DB_PATH)
            cur = conn.cursor()
            for f in black_files:
                # 文件名格式: {model_id[:8]}_thumb.jpg
                short_id = f.stem.replace('_thumb', '')
                cur.execute(
                    "UPDATE models_3d SET thumbnail_url = NULL, camera_params = NULL WHERE id LIKE ? OR id LIKE ?",
                    (f"{short_id}%", f"%{short_id}%")
                )
                if cur.rowcount > 0:
                    print(f"  - DB: {short_id} → 已清空 thumbnail_url + camera_params")
            conn.commit()
            conn.close()
        except Exception as e:
            print(f"  ❌ DB 更新失败: {e}")
            print("  💡 如果是 PostgreSQL，请用 psql 手动执行 UPDATE")
    else:
        print()
        print(f"⚠️  未找到 SQLite DB: {DB_PATH}")
        print("   如果你用的是 PostgreSQL，请手动执行:")
        for f in black_files:
            short_id = f.stem.replace('_thumb', '')
            print(f'   UPDATE models_3d SET thumbnail_url = NULL, camera_params = NULL WHERE id LIKE \'{short_id}%\';')

    print()
    print("✅ 清理完成！刷新页面（Ctrl+Shift+R）后，列表会显示 placeholder")
    print("   再次进入模型点 📷 即可重新生成正确的海报（viewer26 已修复）")
    return 0


if __name__ == '__main__':
    sys.exit(main())
