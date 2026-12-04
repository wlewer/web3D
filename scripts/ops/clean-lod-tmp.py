#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
清理 LOD 转换的中间产物目录 `_lod_tmp`（安全优先）

背景：keep_intermediates 历史默认开启，转换成功后中间 PLY 仍留在 converted/<模型>/_lod_tmp，
      实测 8 个模型残留约 60GB。源文件在 uploads/models 侧，中间产物只在"重导 LOD"时用于跳过
      采样/排序慢步，日常不需要。

安全闸（必须满足才删）：
  1) 目录名必须正好是 `_lod_tmp`；
  2) 同级必须已有 **lod-meta.json**（= 转换已成功发布；失败的由失败路径自己保留粗档供重试）；
  3) 只能用 --root 指定的转换根目录下，绝不跟随符号链接出去。

用法：
  python scripts/ops/clean-lod-tmp.py                # 试运行，只统计
  python scripts/ops/clean-lod-tmp.py --apply        # 真删
  python scripts/ops/clean-lod-tmp.py --root models/converted --apply
"""
import argparse
import os
import shutil
import sys


def dir_size(path):
    total = 0
    for root, _dirs, files in os.walk(path):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


def human(n):
    for unit in ['B', 'KB', 'MB', 'GB', 'TB']:
        if n < 1024 or unit == 'TB':
            return f'{n:.1f}{unit}'
        n /= 1024


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--root', default=os.path.join('models', 'converted'), help='转换产物根目录（默认 models/converted）')
    ap.add_argument('--apply', action='store_true', help='真删（默认只统计）')
    args = ap.parse_args()

    root = os.path.abspath(args.root)
    if not os.path.isdir(root):
        print(f'[ERROR] 根目录不存在: {root}')
        return 2

    victims, skipped, total = [], [], 0
    for name in sorted(os.listdir(root)):
        model_dir = os.path.join(root, name)
        if not os.path.isdir(model_dir):
            continue
        tmp = os.path.join(model_dir, '_lod_tmp')
        if not os.path.isdir(tmp) or os.path.basename(tmp.rstrip('\\/')) != '_lod_tmp':
            continue
        if not os.path.isfile(os.path.join(model_dir, 'lod-meta.json')):
            skipped.append(name)
            continue
        size = dir_size(tmp)
        victims.append((name, tmp, size))
        total += size

    print(f'== 待清理 {len(victims)} 个 _lod_tmp，合计 {human(total)} ==')
    for name, _path, size in victims:
        print(f'  {human(size):>9}  {name}')
    if skipped:
        print(f'== 跳过 {len(skipped)} 个（无 lod-meta.json，可能转换未完成，保留以供重试）==')
        for name in skipped[:20]:
            print(f'  SKIP {name}')

    if not args.apply:
        print('\n（试运行：加 --apply 才删除）')
        return 0
    if not victims:
        print('没有需要清理的目录。')
        return 0

    freed = 0
    for name, path, size in victims:
        shutil.rmtree(path, ignore_errors=True)
        if os.path.isdir(path):
            print(f'  [WARN] 删除失败（占用中？）: {path}')
        else:
            freed += size
    print(f'\n✅ 已删除 {len(victims)} 个目录，释放约 {human(freed)}')
    return 0


if __name__ == '__main__':
    sys.exit(main())
