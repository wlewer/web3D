"""剔除高斯 PLY 的离群点（默认：距中位数 >3m 的顶点）。

用途：训练产物常出现 1–8% 的远距离浮点，主导包围盒并污染预览；
过滤后体积下降、视觉更干净，不影响近景主体。
用法: python scripts/filter-splat-outliers.py in.ply out.ply [--radius 3] [--percentile 99.5]
"""
import argparse
import struct
import sys

import numpy as np


def read_header(data):
    end = data.index(b'end_header')
    off = end + len(b'end_header')
    while data[off] != 0x0A:
        off += 1
    off += 1
    head = data[:end].decode('latin1')
    if 'binary_little_endian' not in head:
        raise SystemExit('只支持 binary_little_endian PLY')
    return head, off


def parse_props(head):
    size = {'char': 1, 'uchar': 1, 'short': 2, 'ushort': 2, 'int': 4, 'uint': 4, 'float': 4, 'double': 8}
    n = 0
    props = []
    for line in head.split('\n'):
        p = line.split()
        if p[:2] == ['element', 'vertex']:
            n = int(p[2])
        elif p[:1] == ['property']:
            props.append((p[2], p[1]))
    return n, props, size


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('src'); ap.add_argument('dst')
    ap.add_argument('--radius', type=float, default=3.0)
    ap.add_argument('--percentile', type=float, default=0.0, help='>0 时用分位数半径（例如 99.5）')
    args = ap.parse_args()

    data = open(args.src, 'rb').read()
    head, body = read_header(data)
    n, props, size = parse_props(head)
    rec = sum(size[t] for _, t in props)
    offs = {}; off = 0
    for name, t in props:
        offs[name] = off; off += size[t]
    xt = dict(props)['x']
    fmt = '<f' if xt == 'float' else '<d'

    xyz = np.zeros((n, 3), dtype=np.float64)
    for i in range(n):
        base = body + i * rec
        for j, k in enumerate('xyz'):
            xyz[i, j] = struct.unpack_from(fmt, data, base + offs[k])[0]
    med = np.median(xyz, axis=0)
    dist = np.linalg.norm(xyz - med, axis=1)
    radius = float(np.percentile(dist, args.percentile)) if args.percentile > 0 else args.radius
    keep = dist <= radius

    out_head = head.replace(f'element vertex {n}', f'element vertex {int(keep.sum())}')
    with open(args.dst, 'wb') as f:
        f.write(out_head.encode('latin1') + b'end_header\n')
        idx = np.flatnonzero(keep)
        for i in idx:
            base = body + int(i) * rec
            f.write(data[base:base + rec])
    sys.stdout.write(f'kept {int(keep.sum())}/{n}, dropped {int((~keep).sum())}, radius={radius:.2f}m, median={np.round(med,3).tolist()}\n')


if __name__ == '__main__':
    main()
