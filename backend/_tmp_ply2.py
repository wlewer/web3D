import struct
import sys
from pathlib import Path

sys.path.insert(0, '.')
import app.services.collision_convert as cc  # noqa: E402

PLY = Path(r'C:\Users\boston\AppData\Local\Temp\collision_dec\6661a009c189bf76.ply')

# 1) 模块自带解析
pts = cc._read_ply_points(PLY)
print('模块解析点数:', len(pts) if pts else 0)
if pts:
    lo, hi = cc.robust_bounds_from_points(pts)
    print('模块 P1/P99 包围盒:', lo, '→', hi, '尺寸', [round(hi[i] - lo[i], 2) for i in range(3)])

# 2) 手动独立解析（核对）
with open(PLY, 'rb') as f:
    head = b''
    while b'end_header' not in head:
        ch = f.readline()
        if not ch:
            break
        head += ch
    base = f.tell()
    print('header 字节数:', len(head), '| base:', base)
    n = 200000
    stride = 13 * 4
    xs, ys, zs = [], [], []
    for i in range(0, n, max(1, n // 100000)):
        f.seek(base + i * stride)
        rec = f.read(stride)
        if len(rec) < stride:
            break
        v = struct.unpack('<13f', rec)
        xs.append(v[0]); ys.append(v[1]); zs.append(v[2])
    for name, arr in (('x', xs), ('y', ys), ('z', zs)):
        a = sorted(arr); m = len(a)
        print(f'  {name}: min={a[0]:.2f} p1={a[m//100]:.2f} median={a[m//2]:.2f} '
              f'p99={a[min(m-1, m*99//100)]:.2f} max={a[-1]:.2f}')
print('参考 meta.json means: x -4.07~4.53 | y -5.35~4.40 | z -1.34~3.74')
