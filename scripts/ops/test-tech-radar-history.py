#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""技术雷达历史快照自检：累加 / 同轮去重 / 最新视图保留。

用法：.venv312/Scripts/python.exe scripts/ops/test-tech-radar-history.py
退出码：0 通过；1 失败。
"""
import os
import sqlite3
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "backend"))

from app.services import tech_radar as tr  # noqa: E402

c = sqlite3.connect(":memory:")
c.row_factory = sqlite3.Row
c.executescript(tr._SCHEMA)

base = {"full_name": "a/b", "owner": {"login": "a"}, "stargazers_count": 100,
        "forks_count": 10, "language": "Python", "pushed_at": "2026-01-01T00:00:00Z"}
tr._upsert_repo(c, base, category="image3d", fetched_at="2026-11-20 10:00:00")
up = dict(base)
up["stargazers_count"] = 120
tr._upsert_repo(c, up, category="gaussian", fetched_at="2026-11-22 10:00:00")
tr._upsert_repo(c, up, category="nerf", fetched_at="2026-11-22 10:00:00")   # 同轮多分类去重
c.commit()

latest = c.execute("SELECT stars FROM tech_radar WHERE repo_full_name='a/b'").fetchone()[0]
hist = [tuple(r) for r in c.execute(
    "SELECT fetched_at, stars FROM tech_radar_history WHERE repo_full_name='a/b' ORDER BY fetched_at"
)]
ok = latest == 120 and len(hist) == 2 and [h[1] for h in hist] == [100, 120]
print("latest", latest, "history", hist)
print("PASS" if ok else "FAIL")
raise SystemExit(0 if ok else 1)
