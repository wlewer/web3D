# -*- coding: utf-8 -*-
"""素材完整性巡检（公开模型）：存在性(HEAD) + 网格格式魔数(Range) + 可疑小文件

用法：python scripts/audit-assets.py [--limit N]
输出：problems 列表（name/format/issue/size/url）；退出码 0（审计工具，不作门禁）
"""
import argparse
import json
import sys
import urllib.parse
import urllib.request

BASE = 'http://localhost:8000'
MESH = ('glb', 'gltf', 'stl', 'obj')


def fetch_public():
    items = []
    for page in range(1, 6):
        url = f'{BASE}/api/v1/models/public?page={page}&page_size=100'
        with urllib.request.urlopen(url, timeout=30) as r:
            d = json.load(r)
        batch = d.get('data') or d.get('items') or []
        if not batch:
            break
        items += batch
    return items


def head(url):
    u = urllib.parse.quote(url, safe='/%')
    req = urllib.request.Request(BASE + u, method='HEAD')
    with urllib.request.urlopen(req, timeout=10) as r:
        return int(r.headers.get('Content-Length') or 0), (r.headers.get('Content-Type') or '')


def magic(url, n=8):
    u = urllib.parse.quote(url, safe='/%')
    req = urllib.request.Request(BASE + u, headers={'Range': f'bytes=0-{n - 1}'})
    with urllib.request.urlopen(req, timeout=10) as r:
        return r.read(n)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--limit', type=int, default=0)
    a = ap.parse_args()
    items = fetch_public()
    if a.limit:
        items = items[:a.limit]
    problems = []
    for m in items:
        name, fmt, url, size = m.get('name'), (m.get('format') or ''), (m.get('model_url') or ''), (m.get('file_size') or 0)
        if not url:
            problems.append(dict(name=name, format=fmt, issue='no-url', size=size, url=url))
            continue
        try:
            cl, ct = head(url)
        except Exception as e:  # noqa: BLE001
            problems.append(dict(name=name, format=fmt, issue=f'HTTP {getattr(e, "code", e)}', size=size, url=url))
            continue
        if cl == 0:
            problems.append(dict(name=name, format=fmt, issue='empty', size=size, url=url))
            continue
        if 'text/html' in ct:
            problems.append(dict(name=name, format=fmt, issue='html', size=size, url=url))
            continue
        if size and size < 1024:
            problems.append(dict(name=name, format=fmt, issue='<1KB', size=size, url=url))
            continue
        if fmt in MESH:
            try:
                b = magic(url)
            except Exception:  # noqa: BLE001
                continue
            if b[:2] == b'PK':
                problems.append(dict(name=name, format=fmt, issue='zip-disguised', size=size, url=url))
            elif b[:1] == b'<':
                problems.append(dict(name=name, format=fmt, issue='html-body', size=size, url=url))
            elif fmt == 'glb' and b[:4] != b'glTF':
                problems.append(dict(name=name, format=fmt, issue='bad-glb-magic', size=size, url=url))
    print(json.dumps({'scanned': len(items), 'problems': problems}, ensure_ascii=False, indent=1))
    return 0


if __name__ == '__main__':
    sys.exit(main())
