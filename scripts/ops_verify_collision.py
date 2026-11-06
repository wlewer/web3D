# -*- coding: utf-8 -*-
"""只读验收器：对**单个模型**的碰撞体按产品自己的判据量一遍，并做记录/盘/机位三方对账。

为什么需要它（2026-11-06《千年处州入画来》案）：DB 里 `walk_ok=true` 与盘上产物**可以不是同一份**
（那次 13:31:08 的静默覆盖让记录说 0.16m/11571 节点、盘上是 0.2m/3771 节点，而且小网格连海报机位
都不覆盖 ⇒ 房间兜底必然 walk_gate_failed）。只看面板绿灯会得出错结论，必须独立量。

它查四件事（全部只读，不写库、不改文件、不跑 GPU 重建）：
  ① 记录侧：metadata.collision 的 has_collision / walk_ok / reason / size_bytes / fill_strategy / metrics
  ② 盘侧：scene.voxel.json 的 gridBounds / voxelResolution / nodeCount 与 .bin 实际字节
  ③ 一致性：记录体积 vs 盘上体积（与巡检项 collision_size_mismatch 同口径）、海报/镜头机位是否落在网格 XZ 内
  ④ 地面连续性：_best_layer_coverage（产品同一把尺子，门槛 ≥50%）

用法：py -3.12 scripts/ops_verify_collision.py <model_id 前缀>
退出码：0 = 记录与盘自洽且验收通过；1 = 有矛盾或不达标（可接进 CI/巡检）；2 = 找不到产物。
"""
import json
import os
import sqlite3
import sys
import time
from urllib.parse import unquote

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB = os.path.join(ROOT, 'backend', 'web3d.db')
MIN_WALK_HORIZONTAL = 5.0     # 米，与引擎 x*2>=5 && z*2>=5 同口径
GATE_COVERAGE = 50.0          # 地面连续性主平面占比门槛（产品口径）
SKIP_DIRS = {'.stash', '__pycache__', '_lod_tmp'}


def _abs_from_url(url):
    if not url:
        return None
    rel = unquote(str(url)).lstrip('/')
    for pre in ('static-models/', 'static/'):
        if rel.startswith(pre):
            rel = rel[len(pre):]
    for base in (os.path.join(ROOT, 'models'), ROOT, os.path.join(ROOT, 'backend')):
        p = os.path.normpath(os.path.join(base, rel))
        if os.path.exists(p):
            return p
    return None


def find_model(prefix):
    c = sqlite3.connect(DB)
    c.row_factory = sqlite3.Row
    rows = list(c.execute(
        "select id,name,format,model_url,stream_url,camera_params,metadata_json "
        "from models_3d where id like ? or name like ?", (prefix + '%', '%' + prefix + '%')))
    c.close()
    return rows


def locate_product(col, model_url, stream_url, name):
    """返回生效产物所在目录（跳过 .stash/.colbak 这类回退位）。"""
    cands = []
    for u in (col.get('url'), stream_url, model_url):
        p = _abs_from_url(u)
        if p:
            cands.append(p if os.path.isdir(p) else os.path.dirname(p))
    seen, found = set(), None
    for d in cands:
        if not os.path.isdir(d) or d in seen:
            continue
        seen.add(d)
        subs = [d] + [os.path.join(d, x) for x in os.listdir(d)
                      if os.path.isdir(os.path.join(d, x)) and x not in SKIP_DIRS
                      and not x.endswith('.colbak')]
        for sub in subs:
            if os.path.isfile(os.path.join(sub, 'scene.voxel.json')):
                found = sub
                break
        if found:
            break
    stashed = [os.path.join(d, '.stash', 'scene.voxel.json') for d in cands if os.path.isdir(d)]
    return found, [p for p in stashed if os.path.isfile(p)]


def main():
    try:
        sys.stdout.reconfigure(encoding='utf-8', errors='replace')
    except Exception:
        pass
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    rows = find_model(sys.argv[1])
    if not rows:
        print(f'未找到模型：{sys.argv[1]}')
        return 2
    r = rows[0]
    md = json.loads(r['metadata_json'] or '{}')
    col = md.get('collision') if isinstance(md.get('collision'), dict) else {}
    print('=== ① 记录侧 ===')
    print(f'  {r[1]}  format={r[2]}  id={r[0][:8]}')
    for k in ('has_collision', 'walk_ok', 'reason', 'eligible', 'size_bytes',
              'fill_strategy', 'horizontal', 'seed', 'walk_metrics', 'walk_issues'):
        if k in col:
            print(f'  collision.{k}=', json.dumps(col[k], ensure_ascii=False, default=str)[:220])

    prod, stashed = locate_product(col, r['model_url'], r['stream_url'], r[1])
    print('=== ② 盘侧 ===')
    if not prod:
        print('  未找到生效 scene.voxel.json（.stash 里有已撤回的旧格子 ⇒ 不能作为达标依据）',
              stashed)
        return 2
    meta = json.loads(open(os.path.join(prod, 'scene.voxel.json'), encoding='utf-8').read())
    bn = os.path.join(prod, 'scene.voxel.bin')
    gb = meta.get('gridBounds') or {}
    mn, mx = gb.get('min') or [], gb.get('max') or []
    real = os.path.getsize(bn) if os.path.isfile(bn) else None
    print('  目录=', os.path.relpath(prod, ROOT))
    print('  voxelResolution=', meta.get('voxelResolution'), 'nodeCount=', meta.get('nodeCount'),
          'version=', meta.get('version'))
    print('  bin=', (round(real / 1024, 1) if real else None), 'KiB  mtime=',
          time.strftime('%m-%d %H:%M:%S', time.localtime(os.path.getmtime(bn))) if real else '-')
    if stashed:
        print('  ⚠ 存在已撤回的备份格子（不是当前生效产物）：',
              [os.path.relpath(p, ROOT) for p in stashed])

    print('=== ③ 一致性 ===')
    bad = []
    _sz = col.get('size_bytes')
    if isinstance(_sz, (int, float)) and real and abs(real - _sz) > max(4096, 0.1 * float(_sz)):
        bad.append(f'记录体积 {int(_sz)}B ≠ 盘上 {real}B（差 {abs(real - int(_sz)) / 1024:.1f}KiB）'
                   f'⇒ 记录描述的不是当前生效产物')
    else:
        print('  体积对账：一致（记录 vs 盘上在 max(4KiB,10%) 容差内）')
    cam = col.get('seed') or []
    cp = r['camera_params']
    cp = json.loads(cp) if isinstance(cp, str) else (cp or {})
    pos = cp.get('position') or cp.get('pos') or []
    probe_pt = pos if len(pos) == 3 else (cam if len(cam) == 3 else None)
    if probe_pt and len(mn) == 3:
        inside = mn[0] <= probe_pt[0] <= mx[0] and mn[2] <= probe_pt[2] <= mx[2]
        print(f'  机位 {probe_pt} 是否在网格 XZ 内 = {inside}（网格 x {mn[0]:.2f}~{mx[0]:.2f} / '
              f'z {mn[2]:.2f}~{mx[2]:.2f}）')
        if not inside:
            bad.append('机位落在碰撞网格外 ⇒ 切行走必然被搬走/下坠')
    if len(mn) == 3:
        sx, sz = mx[0] - mn[0], mx[2] - mn[2]
        print(f'  网格水平跨度 X={sx:.2f}m Z={sz:.2f}m（引擎门 ≥{MIN_WALK_HORIZONTAL}m）')
        if min(sx, sz) < MIN_WALK_HORIZONTAL:
            bad.append(f'网格水平跨度不达标（min {min(sx, sz):.2f}m < {MIN_WALK_HORIZONTAL}m）')

    print('=== ④ 地面连续性（产品同一把尺子）===')
    sys.path.insert(0, os.path.join(ROOT, 'backend'))
    try:
        from pathlib import Path
        from app.services.collision_convert import _VoxelGrid, _best_layer_coverage
        g = _VoxelGrid.load(Path(prod))
        if g is None:
            print('  网格加载失败 ⇒ invalid，不能据此判定达标')
            return 1
        by, cov = _best_layer_coverage(g, stride=4)
        print(f'  最佳可站层 y={by}m  主平面覆盖率={round(cov, 1)}%  门槛≥{GATE_COVERAGE}% ⇒',
              '通过' if cov >= GATE_COVERAGE else '不通过')
        if cov < GATE_COVERAGE:
            bad.append(f'连续地面主平面仅 {round(cov, 1)}% < {GATE_COVERAGE}%')
    except Exception as e:
        print('  判据调用失败:', type(e).__name__, str(e)[:120])
        return 1

    print('=== 结论 ===')
    if bad:
        print('  不达标/有矛盾：')
        for b in bad:
            print('   ·', b)
        return 1
    print('  达标：记录与盘自洽、机位在网格内、跨度与地面连续性均过门'
          f'（walk_ok={col.get("walk_ok")}）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
