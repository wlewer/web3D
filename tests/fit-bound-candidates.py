# -*- coding: utf-8 -*-
"""
fit-bound-candidates.py — LOD 模型「主体 bound」候选对照实验（一次运行，出覆盖率对比）
=========================================================================================
背景：石头绿植园 lod-meta 的 tree.bound 对角线 2697 米——含 floaters 的空域把包围盒撑爆，
引擎 auto-fit 拉到千米外 ⇒ 画面覆盖率仅 5%（海报撤了、四层在跑，但看不到东西）。
DB 相机机位也在原点附近（主体中心约 [56,119,-179]），指向空区，救不回画面。

本脚本：用**实际瓦片数据**算出几个候选主体 bound（按瓦片尺寸离群阈值分档），
逐个写入 lod-meta.json 并用直开探针（DIRECT=1）测量真实画面覆盖率，选最优者落定。
"""
import json, math, os, subprocess, sys, shutil
import numpy as np
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIRC = os.path.join(ROOT, 'models', 'supersplat', '8c77631c')
META = os.path.join(DIRC, 'lod-meta.json')
BAK = os.path.join(DIRC, 'lod-meta.bak2697.json')
if not os.path.exists(BAK):
    shutil.copy2(META, BAK)
ORIG = json.load(open(BAK, encoding='utf-8'))

exp = lambda w: math.copysign(math.exp(abs(w)) - 1, w)

# —— 1. 从瓦片 meta 聚合瓦片级 bbox ——
base = json.load(open(META, encoding='utf-8'))
tiles = []
for fn in base.get('filenames', []):
    d = fn.split('/')[0]
    p = os.path.join(DIRC, d, 'meta.json')
    if not os.path.exists(p):
        continue
    tm = json.load(open(p, encoding='utf-8'))
    mn, mx = tm['means']['mins'], tm['means']['maxs']
    lo = [exp(mn[i]) for i in range(3)]
    hi = [exp(mx[i]) for i in range(3)]
    size = max(hi[i] - lo[i] for i in range(3))
    tiles.append((d, size, lo, hi))
sizes = sorted(t[1] for t in tiles)
med = float(np.median(sizes))
print(f'瓦片 {len(tiles)} 个，尺寸中位数 {med:.1f}m，最大 {sizes[-1]:.1f}m')

def bound_for(keep_ratio):
    thr = med * keep_ratio
    keep = [t for t in tiles if t[1] <= thr] or tiles
    lo = [min(t[2][i] for t in keep) for i in range(3)]
    hi = [max(t[3][i] for t in keep) for i in range(3)]
    return lo, hi, len(keep), math.dist(lo, hi)

cands = []
for ratio in (8, 3, 1.5):
    lo, hi, n, diag = bound_for(ratio)
    cands.append((ratio, lo, hi, n, diag))
    print(f'候选 ×{ratio}: 保留 {n} 瓦片, 对角 {diag:.0f}m, lo={[round(v,0) for v in lo]}, hi={[round(v,0) for v in hi]}')

# —— 2. 逐个候选：写 bound → 直开探针 → 统计覆盖率 ——
def set_bound(lo, hi):
    m = json.load(open(BAK, encoding='utf-8'))
    m['tree']['bound'] = {'min': [float(v) for v in lo], 'max': [float(v) for v in hi]}
    json.dump(m, open(META, 'w', encoding='utf-8'))

def measure(tag):
    out = os.path.join(ROOT, 'tests', 'out', 'ply-shrink', 'direct-8c77631c-lod-meta')
    if os.path.isdir(out):
        shutil.rmtree(out)
    env = dict(os.environ)
    env.update({'DIRECT': '1', 'CONTENT': '/static-models/supersplat/8c77631c/lod-meta.json',
                'REALGPU': '1', 'VW': '900', 'VH': '560'})
    subprocess.run(['node', 'tests/probe-ply-shrink-e2e.mjs'], cwd=ROOT, env=env,
                   stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=300)
    vals = []
    if os.path.isdir(out):
        for f in sorted(os.listdir(out)):
            if f.endswith('.png'):
                a = np.array(Image.open(os.path.join(out, f)).convert('RGB')).astype(float)
                lum = a.mean(axis=2)
                vals.append(((lum > 25).mean(), lum.mean(), f))
    if not vals:
        return None
    vals.sort(key=lambda x: -x[0])
    return vals[0]

results = []
for ratio, lo, hi, n, diag in cands:
    set_bound(lo, hi)
    best = measure(f'x{ratio}')
    cov = best[0] if best else -1
    print(f'>>> 候选 ×{ratio} (对角 {diag:.0f}m): 最佳帧 cov={cov:.3f} lum={best[1]:.1f} [{best[2]}]')
    results.append((ratio, lo, hi, diag, cov))

results.sort(key=lambda r: -r[4])
best = results[0]
print('\n===== 结论 =====')
for ratio, lo, hi, diag, cov in results:
    print(f'×{ratio}: 对角 {diag:.0f}m → cov {cov:.3f}')
print(f'最优: ×{best[0]} 对角 {best[3]:.0f}m cov={best[4]:.3f}')
set_bound(best[1], best[2])
print('已落定最优 bound 到 lod-meta.json（原值备份 lod-meta.bak2697.json）')
