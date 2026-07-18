#!/usr/bin/env python
# -*- coding: utf-8 -*-
import sys, io
sys.stdout = io.TextIOWrapper(sys.stdout.buffer, encoding='utf-8')
"""
一键清掉所有黑图缩略图：
1. 扫描 backend/static/covers/*_thumb.jpg
2. 判断黑图（mean<15, std<5）
3. 删除文件 + 数据库 thumbnail_url 置空 + 旧文件备份到 .bak_black
"""
import os, sys, shutil, json, datetime
from pathlib import Path
import numpy as np
from PIL import Image

COVERS_DIR = Path("d:/HBuilderProjects/web3D/backend/static/covers")
BACKUP_DIR = COVERS_DIR / ".bak_black"

# 尝试连接数据库
def clear_db_thumbnail_url(model_id_short):
    """数据库置空 thumbnail_url（通过 .env 找到连接）"""
    try:
        import psycopg2
        env = Path("d:/HBuilderProjects/web3D/configs/local.env")
        if not env.exists():
            print("  ⚠️ 找不到 configs/local.env，跳过数据库更新")
            return False
        cfg = {}
        for line in env.read_text(encoding='utf-8').splitlines():
            if '=' in line and not line.strip().startswith('#'):
                k, v = line.split('=', 1)
                cfg[k.strip()] = v.strip()
        conn = psycopg2.connect(
            host=cfg.get('POSTGRES_HOST', 'localhost'),
            port=int(cfg.get('POSTGRES_PORT', 5432)),
            user=cfg.get('POSTGRES_USER', 'postgres'),
            password=cfg.get('POSTGRES_PASSWORD', '123456'),
            dbname=cfg.get('POSTGRES_DB', 'postgres'),
        )
        cur = conn.cursor()
        # 用前缀匹配，因为缩略图文件 id 是模型 id 前 8 位
        cur.execute(
            "UPDATE models SET thumbnail_url = NULL, thumbnail_version = NULL "
            "WHERE id LIKE %s",
            (f"{model_id_short}%",)
        )
        conn.commit()
        rows = cur.rowcount
        cur.close()
        conn.close()
        return rows
    except ImportError:
        print("  ⚠️ 缺 psycopg2，跳过数据库更新")
        return False
    except Exception as e:
        print(f"  ⚠️ 数据库更新失败: {e}")
        return False


def main():
    BACKUP_DIR.mkdir(exist_ok=True)
    black = []
    for f in COVERS_DIR.iterdir():
        if not f.name.endswith('_thumb.jpg'):
            continue
        try:
            arr = np.array(Image.open(f).convert('RGB'))
            if arr.mean() < 15 and arr.std() < 5:
                mt = datetime.datetime.fromtimestamp(f.stat().st_mtime).strftime('%Y-%m-%d %H:%M:%S')
                black.append((f, mt, f.stat().st_size // 1024))
        except Exception as e:
            print(f"跳过 {f.name}: {e}")

    if not black:
        print("✅ 没有黑图，无需清理")
        return

    print(f"🔍 发现 {len(black)} 个黑图，开始清理...\n")
    for f, mt, kb in sorted(black):
        mid = f.stem.replace('_thumb', '')
        # 1) 备份
        bak = BACKUP_DIR / f.name
        shutil.copy2(f, bak)
        # 2) 删除原文件
        f.unlink()
        # 3) 数据库置空
        rows = clear_db_thumbnail_url(mid)
        print(f"  ✅ [{mt}] {f.name:30s} ({kb}KB) → DB rows={rows}")

    print(f"\n🎉 清理完成！{len(black)} 个黑图已删除（备份到 {BACKUP_DIR}）")
    print("\n📋 下一步：")
    print("  1. Ctrl+Shift+R 硬刷 http://localhost:5173/showcase")
    print("  2. 列表里那 13 个模型会显示默认占位图")
    print("  3. 逐个点开 → 等加载完 → 📷 → 关闭")
    print("  4. handleThumbnailSaved 会自动 reload 那一张卡片")


if __name__ == "__main__":
    main()
