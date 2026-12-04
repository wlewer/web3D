#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
清理 models/converted 根目录下的「任务残留目录」（auto-lod-* / batch-lod-* / auto-col-* …）。

背景（2026-11-20 用户实锤）：转换产物已发布到 converted/<模型名>/，但任务工作目录
`converted/<task_id>/` 只剩 status.json + run.log，实测 57 个，污染 converted 根。

安全闸（全部满足才处理）：
  1) 目录名匹配任务前缀；
  2) 目录内**只有** status.json / run.log（任何产物/分块 ⇒ 跳过）；
  3) DB 里该 task_id 不是 running/queued/paused；
  4) 默认只试运行；--apply 才真删；--days N 保留最近 N 天（默认 3）。

用法：
  python scripts/ops/clean-task-dirs.py            # 试运行
  python scripts/ops/clean-task-dirs.py --apply
"""
import argparse
import os
import re
import shutil
import sqlite3
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONVERTED = ROOT / 'models' / 'converted'
DB = ROOT / 'backend' / 'web3d.db'
PREFIX = re.compile(r'^(auto-lod|batch-lod|auto-col|batch-col|restart-rq)-')
ALLOW = {'status.json', 'run.log'}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--apply', action='store_true')
    ap.add_argument('--days', type=int, default=3, help='保留最近 N 天（按目录 mtime）')
    a = ap.parse_args()

    busy = set()
    try:
        c = sqlite3.connect(str(DB))
        for (tid,) in c.execute("select task_id from convert_tasks where status in ('running','queued','paused')"):
            if tid:
                busy.add(str(tid))
        c.close()
    except Exception as e:  # noqa: BLE001
        print(f'[WARN] 读 DB 失败（将保守跳过全部）: {e}')

    now = time.time()
    victims, skipped = [], []
    for d in CONVERTED.iterdir():
        if not d.is_dir() or not PREFIX.match(d.name):
            continue
        if d.name in busy:
            skipped.append((d.name, '任务在运行'))
            continue
        files = {p.name for p in d.iterdir() if p.is_file()}
        subdirs = [p for p in d.iterdir() if p.is_dir()]
        if subdirs or (files - ALLOW):
            skipped.append((d.name, f'非纯日志目录 {sorted(files)[:3]}'))
            continue
        if (now - d.stat().st_mtime) < a.days * 86400:
            skipped.append((d.name, '在保留期内'))
            continue
        victims.append(d)

    print(f'== 可清理 {len(victims)} 个任务残留目录 ==')
    for d in victims:
        print('  ', d.name)
    print(f'== 跳过 {len(skipped)} 个 ==')
    for n, why in skipped[:15]:
        print('   SKIP', n, '-', why)
    if not a.apply:
        print('\n（试运行：加 --apply 才删除）')
        return 0
    total = 0
    for d in victims:
        size = sum(p.stat().st_size for p in d.rglob('*') if p.is_file())
        try:
            shutil.rmtree(d)
            total += size
            print('  removed', d.name, f'{size/1024/1024:.1f}MB')
        except Exception as e:  # noqa: BLE001
            print('  FAIL', d.name, e)
    print(f'== 完成，释放 {total/1024/1024:.1f}MB ==')
    return 0


if __name__ == '__main__':
    raise SystemExit(main())
