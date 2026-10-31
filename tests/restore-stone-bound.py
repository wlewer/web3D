# -*- coding: utf-8 -*-
"""
restore-stone-bound.py — 一键恢复石头绿植园的可用 bound（±12m）
=========================================================================================
背景：`tests/rebuild-stone-lod.py` 的后台清洗若完成，会用「清洗后数据的真实 bound」
自动覆盖 lod-meta.json——但实测（2026-10-13/14）该模型的巨型失焦 splat 未被 -F 清除，
大 bound 下 fit 视角会被糊斑挡死（覆盖率 0.24~0.44 且内容不可辨）；±12m 是当前
验证过的最优构图（海报撤后 cov 0.828、L1→L4 全程有内容）。

用法：python tests/restore-stone-bound.py   （幂等，随时可跑）
"""
import json, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
P = os.path.join(ROOT, 'models', 'supersplat', '8c77631c', 'lod-meta.json')
if not os.path.exists(P):
    print('❌ lod-meta.json 不存在'); sys.exit(1)

m = json.load(open(P, encoding='utf-8'))
b = m['tree']['bound']
diag = sum((b['max'][i] - b['min'][i]) ** 2 for i in range(3)) ** 0.5
print(f'当前 bound 对角线: {diag:.1f} 米')

if abs(diag - 41.57) < 1.0:   # ±12m 的体对角线 = 12*sqrt(3)*2 ≈ 41.57
    print('✅ 已经是 ±12m，无需恢复'); sys.exit(0)

if not os.path.exists(os.path.join(ROOT, 'models', 'supersplat', '8c77631c', 'lod-meta.bak2697.json')):
    print('⚠ 找不到 bak2697 备份（瓦片 filenames 可能变化）——仅收缩 bound 至 ±12m')
m['tree']['bound'] = {'min': [-12.0, -12.0, -12.0], 'max': [12.0, 12.0, 12.0]}
json.dump(m, open(P, 'w', encoding='utf-8'))
print('✅ bound 已恢复 ±12m（画面实测 cov 0.828 / 海报撤后无缝）')
