import struct
import sys
from pathlib import Path

sys.path.insert(0, '.')
PLY = Path(r'C:\Users\boston\AppData\Local\Temp\collision_dec\6661a009c189bf76.ply')
with open(PLY, 'rb') as f:
    head = b''
    while b'end_header' not in head:
        head += f.readline()
print('=== PLY 头部 ===')
print(head.decode('ascii', 'ignore')[:800])

# 用正确方式解析：按头部属性的实际类型累计偏移
lines = head.decode('ascii', 'ignore').splitlines()
fmt = next(l for l in lines if l.startswith('format'))
count = next(int(l.split()[-1]) for l in lines if l.startswith('element vertex'))
props = []
for l in lines:
    if l.startswith('property'):
        p = l.split()
        if p[1] == 'list':
            props.append((p[-1], 'list'))
        else:
            props.append((p[-1], p[1]))
print('format:', fmt)
print('vertex count:', count)
print('props:', props)

TYPE_SIZE = {'char': 1, 'uchar': 1, 'int8': 1, 'uint8': 1, 'short': 2, 'ushort': 2,
             'int16': 2, 'uint16': 2, 'int': 4, 'uint': 4, 'int32': 4, 'uint32': 4,
             'float': 4, 'float32': 4, 'double': 8, 'float64': 8}
TYPE_FMT = {'char': 'b', 'uchar': 'B', 'int8': 'b', 'uint8': 'B', 'short': 'h', 'ushort': 'H',
            'int16': 'h', 'uint16': 'H', 'int': 'i', 'uint': 'I', 'int32': 'i', 'uint32': 'I',
            'float': 'f', 'float32': 'f', 'double': 'd', 'float64': 'd'}

if 'binary_little_endian' in fmt and all(t != 'list' for _, t in props):
    fmts = '<' + ''.join(TYPE_FMT[t] for _, t in props)
    stride = struct.calcsize(fmts)
    idx = {n: i for i, (n, _) in enumerate(props)}
    print('\nstride:', stride, '| x/y/z 索引:', idx.get('x'), idx.get('y'), idx.get('z'))
    xs, ys, zs = [], [], []
    with open(PLY, 'rb') as f:
        f.seek(len(head))
        step = max(1, count // 200000)
        for i in range(0, count, step):
            f.seek(len(head) + i * stride)
            rec = f.read(stride)
            if len(rec) < stride:
                break
            vals = struct.unpack(fmts, rec)
            xs.append(vals[idx['x']]); ys.append(vals[idx['y']]); zs.append(vals[idx['z']])
    for name, arr in (('x', xs), ('y', ys), ('z', zs)):
        arr2 = sorted(arr)
        n = len(arr2)
        print(f'  {name}: min={arr2[0]:.2f} p1={arr2[n//100]:.2f} median={arr2[n//2]:.2f} '
              f'p99={arr2[min(n-1, n*99//100)]:.2f} max={arr2[-1]:.2f}')
    print('\n参考（meta.json means）: x -4.07~4.53 | y -5.35~4.40 | z -1.34~3.74')
