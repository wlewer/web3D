# -*- coding: utf-8 -*-
"""审计汇总：把 scripts/_audit-*.jsonl 合并成一张表（按名字去重，保留最后一次）

用法：python scripts/audit-report.py [glob...]
输出：总量/路线/格式/引擎分布、覆盖率与中心亮度分位、异常清单。
★ 2026-11-25：DARK/BLACK/TINY/GREY 会与该模型**自己的海报**比对 —— 海报同样是
  「黑底小主体 / 低亮」时判为「内容如此」（不计异常）。此前 #213（黑底人像）被
  误报 DARK，把真异常的注意力稀释掉了。
"""
import glob
import io
import json
import os
import sqlite3
import sys
import urllib.request
from collections import Counter

try:
    from PIL import Image
except Exception:  # noqa: BLE001
    Image = None

API = os.environ.get('WB_API', 'http://127.0.0.1:8000')
DB = os.environ.get('WB_DB', 'backend/web3d.db')
CACHE = 'scripts/_poster-stats.json'
SOFT = {'DARK', 'BLACK', 'TINY', 'GREY'}


def load(paths):
    rows = {}
    for p in paths:
        try:
            for ln in open(p, encoding='utf-8'):
                ln = ln.strip()
                if not ln:
                    continue
                try:
                    r = json.loads(ln)
                except Exception:  # noqa: BLE001
                    continue
                name = r.get('name')
                if not name or r.get('cover') is None:
                    continue
                rows[name] = r   # 后写的覆盖先写的
        except OSError:
            continue
    return list(rows.values())


def pct(v, total):
    return f'{v * 100 / max(1, total):.1f}%'


def poster_stats():
    """名字 → {cover, centre}（海报自身的覆盖与中心亮度，40/255 阈值同采样脚本）"""
    try:
        cache = json.load(open(CACHE, encoding='utf-8'))
    except Exception:  # noqa: BLE001
        cache = {}
    if Image is None:
        return cache
    try:
        con = sqlite3.connect(DB)
        rows = dict(con.execute(
            "select name, thumbnail_url from models_3d where status='approved' and thumbnail_url is not null"))
    except Exception:  # noqa: BLE001
        return cache
    changed = False
    for name, url in rows.items():
        if name in cache or not url:
            continue
        try:
            with urllib.request.urlopen(API + url, timeout=20) as r:
                buf = r.read()
            im = Image.open(io.BytesIO(buf)).convert('L')
            w, h = im.size
            px = im.load()
            lit = n = 0
            for y in range(0, h, 2):
                for x in range(0, w, 2):
                    n += 1
                    if px[x, y] > 40:
                        lit += 1
            cx0, cx1 = int(w * 0.42), int(w * 0.58)
            cy0, cy1 = int(h * 0.42), int(h * 0.58)
            cl = sum(px[x, y] for y in range(cy0, cy1) for x in range(cx0, cx1)) / max(1, (cx1 - cx0) * (cy1 - cy0))
            cache[name] = {'cover': round(lit / max(1, n), 3), 'centre': round(cl, 1)}
            changed = True
        except Exception:  # noqa: BLE001
            continue
    if changed:
        try:
            json.dump(cache, open(CACHE, 'w', encoding='utf-8'), ensure_ascii=False)
        except Exception:  # noqa: BLE001
            pass
    return cache


def main():
    paths = sys.argv[1:] or sorted(glob.glob('scripts/_audit-*.jsonl'))
    rows = load(paths)
    if not rows:
        print('no audit rows')
        return 0
    print(f'模型（按名字去重）: {len(rows)}   来源: {", ".join(paths)}')
    for key in ('route', 'fmt', 'engine'):
        c = Counter(str(r.get(key) or '?') for r in rows)
        print(f'{key}: ' + ', '.join(f'{k}={v}' for k, v in c.most_common()))
    cov = sorted(r['cover'] for r in rows)
    lum = sorted((r.get('centre') or {}).get('luma', 0) for r in rows)
    print('覆盖率 p10/p50/p90: %.1f%% / %.1f%% / %.1f%%' % (cov[len(cov)//10]*100, cov[len(cov)//2]*100, cov[len(cov)*9//10]*100))
    print(f'中心亮度 p10/p50/p90: {lum[len(lum)//10]:.0f} / {lum[len(lum)//2]:.0f} / {lum[len(lum)*9//10]:.0f}')

    posters = poster_stats()
    real, content = [], []
    for r in rows:
        flags = [f for f in (r.get('flag') or 'OK').split(',') if f and f != 'OK']
        if not flags:
            continue
        ps = posters.get(r.get('name'))
        c = (r.get('centre') or {}).get('luma', 0) or 0
        # 只有「观感类」flag 且海报本身同样暗/小 ⇒ 内容如此，不算缺陷
        if ps and set(flags) <= SOFT and (not flags or all(
            (f == 'DARK' and c < 25 and (ps['centre'] < 60 or ps['cover'] < 0.05))
            or (f == 'BLACK' and r.get('cover', 0) < 0.02 and ps['cover'] < 0.03)
            or (f == 'TINY' and r.get('cover', 0) <= 0.03 and ps['cover'] <= 0.06)
            or (f == 'GREY' and r.get('sat', 1) < 0.02 and ps['cover'] < 0.05)
            for f in flags)):
            content.append((r, ps))
        else:
            real.append(r)

    print(f'异常（真实）: {len(real)}')
    for r in sorted(real, key=lambda x: -(x.get('cover') or 0)):
        c = r.get('centre') or {}
        print(f"  - #{r.get('idx')} {r.get('name')} [{r.get('route')}/{r.get('fmt')}/{r.get('engine') or '-'}] "
              f"cover={r.get('cover'):.3f} bbox={r.get('bbox')} centre.luma={c.get('luma')} flag={r.get('flag')}")
    if content:
        print(f'与海报一致（内容本身暗/小，不计缺陷）: {len(content)}')
        for r, ps in content:
            print(f"  - #{r.get('idx')} {r.get('name')} flag={r.get('flag')} "
                  f"viewer(cover={r.get('cover'):.3f}, luma={(r.get('centre') or {}).get('luma')}) "
                  f"poster(cover={ps['cover']:.3f}, luma={ps['centre']})")
    ok = len(rows) - len(real) - len(content)
    print(f'\n结论：{ok}/{len(rows)} 正常，{len(real)} 真实异常，{len(content)} 内容如此')
    return 0


if __name__ == '__main__':
    sys.exit(main())
