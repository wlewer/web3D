"""
批量初始化模型缩略图：遍历所有 approved 模型，
用 splat-transform 的 --thumbnail 或 --render 模式生成 webp 预览图
"""
import json
import subprocess
import sqlite3
import sys
import os
import urllib.parse
from pathlib import Path

# 项目根目录
ROOT = Path(__file__).resolve().parent.parent
DB_PATH = ROOT / "backend" / "web3d_test.db"
MODELS_DIR = ROOT / "models"

def main():
    # 1. 连接数据库
    conn = sqlite3.connect(str(DB_PATH))
    c = conn.cursor()
    c.execute("SELECT id, name, model_url, format FROM models_3d WHERE status='approved' AND (thumbnail_url IS NULL OR thumbnail_url = '')")
    rows = c.fetchall()
    print(f"Found {len(rows)} models without thumbnails")
    
    if not rows:
        print("All models already have thumbnails!")
        return
    
    # 2. 对每个模型生成缩略图
    for mid, name, model_url, fmt in rows:
        if not model_url:
            continue
        
        # 解析本地文件路径
        if model_url.startswith('/static-models/'):
            rel_path = model_url.replace('/static-models/', '')
            file_path = MODELS_DIR / rel_path
        else:
            file_path = Path(model_url)
        
        if not file_path.exists():
            print(f"  SKIP {name}: file not found at {file_path}")
            continue
        
        # 缩略图输出路径（在 previews 目录下）
        preview_dir = ROOT / "previews"
        preview_dir.mkdir(parents=True, exist_ok=True)
        thumb_path = preview_dir / f"{mid}.webp"
        
        if thumb_path.exists() and thumb_path.stat().st_size > 0:
            # 已有缩略图，直接更新数据库
            thumb_url = f"/previews/{mid}.webp"
            c.execute("UPDATE models_3d SET thumbnail_url = ? WHERE id = ?", (thumb_url, mid))
            conn.commit()
            print(f"  DONE {name}: already exists")
            continue
        
        print(f"  GENERATING {name} ({fmt}, {file_path.name})...")
        
        # 用 splat-transform 渲染缩略图
        try:
            result = subprocess.run(
                ["splat-transform", str(file_path), str(thumb_path), "--thumbnail", "--size", "512x512"],
                capture_output=True, text=True, timeout=120
            )
            if thumb_path.exists() and thumb_path.stat().st_size > 0:
                thumb_url = f"/previews/{mid}.webp"
                c.execute("UPDATE models_3d SET thumbnail_url = ? WHERE id = ?", (thumb_url, mid))
                conn.commit()
                print(f"  ✅ {name}: thumbnail generated ({thumb_path.stat().st_size/1024:.0f}KB)")
            else:
                print(f"  ❌ {name}: splat-transform failed: {result.stderr[:200]}")
        except subprocess.TimeoutExpired:
            print(f"  ⏰ {name}: timeout (skipped)")
        except FileNotFoundError:
            print("  ERROR: splat-transform not found!")
            break
    
    conn.close()
    print(f"\nDone! Processed {len(rows)} models")

if __name__ == "__main__":
    main()
