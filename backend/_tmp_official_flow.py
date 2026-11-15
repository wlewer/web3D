"""真机验证：官方流程（稳健包围盒 + filter-cluster + 按场景类型 fill + carve）在丽水莲都源上的效果。"""
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, '.')
import app.services.collision_convert as cc  # noqa: E402

PLY = Path(r'C:\Users\boston\AppData\Local\Temp\collision_dec\6661a009c189bf76.ply')
if not PLY.exists():
    cands = sorted(Path(r'C:\Users\boston\AppData\Local\Temp\collision_dec').glob('*.ply'),
                   key=lambda p: -p.stat().st_size)
    PLY = cands[0]
OUT = Path('..').resolve() / '_tmp_verify'
OUT.mkdir(exist_ok=True)

print('输入源（丽水莲都 200k 降采样 PLY）:', PLY, f'{PLY.stat().st_size/1048576:.2f}MB')

pts = cc._read_ply_points(PLY)
print('抽样点数:', len(pts) if pts else 0)
lo, hi = cc.robust_bounds_from_points(pts)
print('P1/P99 稳健包围盒:', lo, '→', hi,
      '尺寸', [round(hi[i] - lo[i], 2) for i in range(3)])
seeds = cc._seed_candidates(lo, hi, pts)
print('seed 候选:', seeds)

scene_type = cc.detect_scene_type({'suggest_fill': None}, [hi[i] - lo[i] for i in range(3)])
print('场景类型判定:', scene_type)

mg = 1.0
pad = [max(mg, 0.15 * (hi[i] - lo[i])) for i in range(3)]
box = [round(lo[i] - pad[i], 3) for i in range(3)] + [round(hi[i] + pad[i], 3) for i in range(3)]
print('裁剪盒:', box)

base = ['node', '../node_modules/@playcanvas/splat-transform/bin/cli.mjs', str(PLY)]


def run(tag, extra):
    out_json = OUT / f'{tag}.voxel.json'
    out_json.unlink(missing_ok=True)
    args = base + [str(out_json), '--voxel-size', '0.05', '--voxel-opacity', '0.1',
                   '--voxel-carve', '1.7,0.2'] + extra
    t0 = time.time()
    r = subprocess.run(args, capture_output=True, text=True, encoding='utf-8', errors='ignore')
    dt = time.time() - t0
    stats = cc._parse_voxel_stats((r.stdout or '') + (r.stderr or ''))
    res = {'tag': tag, 'rc': r.returncode, 'sec': round(dt, 1), 'stats': stats}
    if out_json.exists():
        v = json.loads(out_json.read_text(encoding='utf-8'))
        gb, sb, res_v = v['gridBounds'], v['sceneBounds'], v['voxelResolution']
        dims = [round((gb['max'][i] - gb['min'][i]) / res_v) for i in range(3)]
        vox = dims[0] * dims[1] * dims[2]
        mn = out_json.with_suffix('.bin')
        res.update({'dims': dims, 'voxels': vox, 'nodes': v['nodeCount'],
                    'density': round(v['nodeCount'] / max(1, vox), 6),
                    'bin_mb': round(mn.stat().st_size / 1048576, 2) if mn.exists() else 0,
                    'scene': [round(sb['max'][i] - sb['min'][i], 1) for i in range(3)]})
        wq = cc.check_walk_quality(OUT / f'.{tag}')
        res['walk_issues'] = []
        # 直接对产物做一次自检（临时目录名即 model_dir）
    return res


s0 = seeds[0]
print('\n=== 逐方案实跑（每个都用真实 CLI）===')
rows = []
for tag, extra in [
    ('A_官方全套_室内fill',
     ['--seed-pos', ','.join(str(v) for v in s0), '--filter-box', ','.join(str(v) for v in box),
      '--filter-cluster', '--voxel-external-fill', '1.6']),
    ('B_官方全套_户外fill',
     ['--seed-pos', ','.join(str(v) for v in s0), '--filter-box', ','.join(str(v) for v in box),
      '--filter-cluster', '--voxel-floor-fill', '2.0']),
    ('C_仅裁剪盒+carve',
     ['--seed-pos', ','.join(str(v) for v in s0), '--filter-box', ','.join(str(v) for v in box)]),
]:
    res = run(tag, extra)
    rows.append(res)
    st = res.get('stats') or {}
    print(f"\n{tag}: rc={res['rc']} {res['sec']}s")
    print(f"   stats: mixed_leaves={st.get('mixed_leaves')} depth={st.get('depth')} "
          f"seed_outside={st.get('seed_outside')}")
    if 'voxels' in res:
        print(f"   grid={res['dims']} 体素={res['voxels']/1e6:.2f}M 节点={res['nodes']:,} "
              f"密度={res['density']*100:.2f}% bin={res['bin_mb']}MB scene={res['scene']}m")

print('\n' + '=' * 70)
print(f'{"方案":22s} {"耗时":>6s} {"体素":>9s} {"节点":>9s} {"密度":>7s} {"bin":>7s} {"scene(m)":>18s}')
for r in rows:
    if 'voxels' not in r:
        print(f"{r['tag']:22s} 失败 rc={r['rc']}")
        continue
    print(f"{r['tag']:22s} {r['sec']:>5.1f}s {r['voxels']/1e6:>8.2f}M {r['nodes']:>9,} "
          f"{r['density']*100:>6.2f}% {r['bin_mb']:>6.2f}M {'x'.join(str(x) for x in r['scene']):>18s}")
print('\n可用样本基准: 密度 0.20%~0.55% / 体素 0.1M~68M / bin 0.01~1.25MB / 边长 ≤0.30m')
