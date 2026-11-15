"""真机验证 v2：裁剪盒用 **model bbox**（meta.json），seed 用 bbox 内点云密度，+ filter-cluster。"""
import json
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, '.')
import app.services.collision_convert as cc  # noqa: E402

PLY = Path(r'C:\Users\boston\AppData\Local\Temp\collision_dec\6661a009c189bf76.ply')
OUT = Path('..').resolve() / '_tmp_verify2'
OUT.mkdir(exist_ok=True)

# model bbox（meta.json means）—— 模型自己的真实范围
MLO = [-4.066, -5.354, -1.345]
MHI = [4.533, 4.400, 3.739]
pad = [max(1.0, 0.15 * (MHI[i] - MLO[i])) for i in range(3)]
BOX = [round(MLO[i] - pad[i], 3) for i in range(3)] + [round(MHI[i] + pad[i], 3) for i in range(3)]
print('model bbox:', MLO, '→', MHI)
print('裁剪盒(bbox+边距):', BOX)

# seed：只用"落在裁剪盒内"的点算密度（忽略远尾）
pts = cc._read_ply_points(PLY) or []
inside = [p for p in pts if BOX[0] <= p[0] <= BOX[3] and BOX[1] <= p[1] <= BOX[4] and BOX[2] <= p[2] <= BOX[5]]
print(f'抽样 {len(pts)}，落在裁剪盒内 {len(inside)}（{len(inside)/max(1,len(pts))*100:.1f}%）')
seeds = cc._seed_candidates(MLO, MHI, inside)
print('seed 候选:', seeds)
center_seed = [round((MLO[0] + MHI[0]) / 2, 3), round(MLO[1] + 1.0, 3), round((MLO[2] + MHI[2]) / 2, 3)]
print('bbox 中心 seed:', center_seed)

base = ['node', '../node_modules/@playcanvas/splat-transform/bin/cli.mjs', str(PLY)]


def run(tag, extra):
    oj = OUT / f'{tag}.voxel.json'
    oj.unlink(missing_ok=True)
    t0 = time.time()
    r = subprocess.run(base + [str(oj), '--voxel-size', '0.05', '--voxel-opacity', '0.1',
                               '--voxel-carve', '1.7,0.2'] + extra,
                       capture_output=True, text=True, encoding='utf-8', errors='ignore')
    dt = time.time() - t0
    st = cc._parse_voxel_stats((r.stdout or '') + (r.stderr or ''))
    row = {'tag': tag, 'rc': r.returncode, 'sec': round(dt, 2), 'stats': st}
    if oj.exists():
        v = json.loads(oj.read_text(encoding='utf-8'))
        gb, sb, res = v['gridBounds'], v['sceneBounds'], v['voxelResolution']
        dims = [round((gb['max'][i] - gb['min'][i]) / res) for i in range(3)]
        vox = dims[0] * dims[1] * dims[2]
        bn = oj.with_suffix('.bin')
        row.update({'voxels': vox, 'nodes': v['nodeCount'],
                    'density': round(v['nodeCount'] / max(1, vox), 6),
                    'bin_mb': round(bn.stat().st_size / 1048576, 2) if bn.exists() else 0,
                    'scene': [round(sb['max'][i] - sb['min'][i], 1) for i in range(3)]})
    return row


rows = []
for tag, extra in [
    ('D_bbox盒+cluster+室外fill_clusterSeed',
     ['--seed-pos', ','.join(str(v) for v in seeds[0]), '--filter-box', ','.join(str(v) for v in BOX),
      '--filter-cluster', '--voxel-floor-fill', '2.0']),
    ('E_bbox盒+cluster+室内fill_centerSeed',
     ['--seed-pos', ','.join(str(v) for v in center_seed), '--filter-box', ','.join(str(v) for v in BOX),
      '--filter-cluster', '--voxel-external-fill', '1.6']),
    ('F_bbox盒+cluster+carve_centerSeed',
     ['--seed-pos', ','.join(str(v) for v in center_seed), '--filter-box', ','.join(str(v) for v in BOX),
      '--filter-cluster']),
    ('G_bbox盒+carve_centerSeed(无cluster)',
     ['--seed-pos', ','.join(str(v) for v in center_seed), '--filter-box', ','.join(str(v) for v in BOX)]),
]:
    row = run(tag, extra)
    rows.append(row)

print('\n' + '=' * 96)
print(f'{"方案":40s} {"耗时":>6s} {"体素":>9s} {"节点":>8s} {"密度":>7s} {"bin":>7s} {"scene(m)":>18s} {"seed越界":>6s}')
for r in rows:
    if 'voxels' not in r:
        print(f"{r['tag']:40s} 失败 rc={r['rc']}")
        continue
    print(f"{r['tag']:40s} {r['sec']:>5.2f}s {r['voxels']/1e6:>8.2f}M {r['nodes']:>8,} "
          f"{r['density']*100:>6.2f}% {r['bin_mb']:>6.2f}M "
          f"{'x'.join(str(x) for x in r['scene']):>18s} {str(r['stats'].get('seed_outside')):>6s}")
print('\n可用基准: 密度 0.20%~0.55% / 体素 ≤2400万 / bin ≤1.25MB级 / 边长 ≤0.30m / seed 不越界')
