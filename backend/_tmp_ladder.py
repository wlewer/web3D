"""按官方阶梯真机验证：fill 变体 × carve 胶囊 × opacity × seed 高度。"""
import json
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, '.')
import app.services.collision_convert as cc  # noqa: E402

PLY = Path(r'C:\Users\boston\AppData\Local\Temp\collision_dec\6661a009c189bf76.ply')
OUT = Path('..').resolve() / '_tmp_ladder'
OUT.mkdir(exist_ok=True)

# 模型 bbox（meta.json）
MLO = [-4.066, -5.354, -1.345]
MHI = [4.533, 4.400, 3.739]
pad = [max(1.0, 0.15 * (MHI[i] - MLO[i])) for i in range(3)]
BOX = ','.join(str(round(v, 3)) for v in
               ([MLO[i] - pad[i] for i in range(3)] + [MHI[i] + pad[i] for i in range(3)]))
CX = round((MLO[0] + MHI[0]) / 2, 3)
CZ = round((MLO[2] + MHI[2]) / 2, 3)
GY = MLO[1]
print(f'bbox 裁剪盒: {BOX}\n中心 x/z: {CX},{CZ}  地面 y: {GY}')

base = ['node', '../node_modules/@playcanvas/splat-transform/bin/cli.mjs', str(PLY)]


def run(tag, seed_y, extra, carve='1.7,0.2', opacity='0.1', cluster=True):
    oj = OUT / f'{tag}.voxel.json'
    oj.unlink(missing_ok=True)
    args = base + [str(oj), '--seed-pos', f'{CX},{round(GY + seed_y, 3)},{CZ}',
                   '--voxel-size', '0.05', '--voxel-opacity', opacity,
                   '--voxel-carve', carve, '--filter-box', BOX]
    if cluster:
        args += ['--filter-cluster']
    args += extra
    t0 = time.time()
    r = subprocess.run(args, capture_output=True, text=True, encoding='utf-8', errors='ignore')
    dt = time.time() - t0
    st = cc._parse_voxel_stats((r.stdout or '') + (r.stderr or ''))
    row = {'tag': tag, 'rc': r.returncode, 'sec': round(dt, 2), 'seed_y': seed_y}
    if oj.exists():
        v = json.loads(oj.read_text(encoding='utf-8'))
        gb, sb, res = v['gridBounds'], v['sceneBounds'], v['voxelResolution']
        dims = [round((gb['max'][i] - gb['min'][i]) / res) for i in range(3)]
        vox = dims[0] * dims[1] * dims[2]
        bn = oj.with_suffix('.bin')
        row.update({'voxels': vox, 'nodes': v['nodeCount'],
                    'density': v['nodeCount'] / max(1, vox),
                    'bin_mb': round(bn.stat().st_size / 1048576, 2) if bn.exists() else 0,
                    'scene': [round(sb['max'][i] - sb['min'][i], 1) for i in range(3)],
                    'mixed': st.get('mixed_leaves'), 'seed_out': st.get('seed_outside')})
    return row


cases = [
    # 官方：Indoor → external-fill；seed 抬高；胶囊/opacity 阶梯
    ('I1_室内fill1.6_seed1', 1.0, ['--voxel-external-fill', '1.6'], '1.7,0.2', '0.1'),
    ('I2_室内fill2.5_seed2', 2.0, ['--voxel-external-fill', '2.5'], '1.5,0.22', '0.1'),
    ('I3_室内fill1.6_seed2_胶囊小', 2.0, ['--voxel-external-fill', '1.6'], '1.2,0.15', '0.05'),
    # 官方：Outdoor → floor-fill；seed 必须高于补出来的地面
    ('O1_户外fill2.0_seed2', 2.0, ['--voxel-floor-fill', '2.0'], '1.7,0.2', '0.1'),
    ('O2_户外fill2.0_seed3', 3.0, ['--voxel-floor-fill', '2.0'], '1.5,0.2', '0.1'),
    # 官方：Object → 不 fill；胶囊缩小兜底
    ('B1_裸carve_seed1', 1.0, [], '1.7,0.2', '0.1'),
    ('B2_裸carve_seed2_胶囊小', 2.0, [], '1.2,0.15', '0.05'),
]
rows = [run(*c) for c in cases]

print('\n' + '=' * 104)
hdr = f'{"方案":28s} {"seed+":>5s} {"耗时":>6s} {"体素":>8s} {"节点":>8s} {"密度":>7s} {"bin":>7s} {"mixed":>8s} {"越界":>5s} {"scene(m)":>16s}'
print(hdr)
for r in rows:
    if 'voxels' not in r:
        print(f"{r['tag']:28s} 失败 rc={r['rc']}")
        continue
    print(f"{r['tag']:28s} {r['seed_y']:>5.1f} {r['sec']:>5.2f}s {r['voxels']/1e6:>7.2f}M "
          f"{r['nodes']:>8,} {r['density']*100:>6.2f}% {r['bin_mb']:>6.2f}M "
          f"{str(r['mixed']):>8s} {str(r['seed_out']):>5s} {'x'.join(str(x) for x in r['scene']):>16s}")
print('\n判定线: 密度 ≥0.05%(合格)/0.20%+(优秀) · 体素 ≤2400万 · bin ≤4MB · 越界=False')
