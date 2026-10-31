#!/usr/bin/env python3
"""C1 修复：收缩 LOD 的 tree.bound 到真实点云范围，让引擎像 RAW 一样框住主体。

为什么有效（已读 viewer26 源码核实）：
  tree.bound -> GSplatOctreeResource.aabb (index.js:58043)
             -> placement.aabb (index.js:57241 回退到 resource.aabb)
             -> createFrameCamera(bbox) (index.js:84476): distance = halfExtents.length()/sin(fov/2)
  即初始取景距离正比于包围盒半边长。官方流式包把 tree.bound 撑大到 82.7（含离群点），
  导致相机被拽远、主体只占 1.6% 屏占比（等框占比探针实测）。收缩到真实范围即可修。

安全约束（避免坑）：
  - 只改 tree.bound.min/max；octree 子节点 bound 是绝对坐标、流式按自身 bound 裁剪，不受影响。
  - 默认自动备份 lod-meta.json -> .bak-c1，可一键回滚。
  - 先 dry-run 打印新旧 bound 与预测取景距离，确认不误切主体再 apply。
  - 百分位裁剪：默认 [2%,98%]，剔除把盒子撑大的极端离群点，保留约 96% 点作取景基准。
"""
import argparse
import json
import math
import os
import re
import shutil
import sys

import numpy as np

PROP_TYPE = {
    'float': '<f4', 'float32': '<f4', 'double': '<f8',
    'uchar': 'u1', 'char': 'i1', 'int': '<i4', 'int32': '<i4',
    'uint': '<u4', 'uint32': '<u4',
}


def find_ply(model_dir: str) -> str | None:
    p = os.path.join(model_dir, 'output.ply')
    if os.path.exists(p):
        return p
    for f in sorted(os.listdir(model_dir)):
        if f.endswith('.ply'):
            return os.path.join(model_dir, f)
    return None


def read_ply_xyz(path: str):
    """读 binary_little_endian PLY，仅取 x/y/z。dtype 由头部属性顺序推导，不依赖固定偏移。"""
    with open(path, 'rb') as f:
        header = b''
        while b'end_header' not in header:
            chunk = f.read(4096)
            if not chunk:
                break
            header += chunk
        h = header.decode('latin1')
        cnt = int(re.search(r'element vertex (\d+)', h).group(1))
        dt = []
        for line in h.splitlines():
            m = re.match(r'property\s+(\w+)\s+(\w+)', line)
            if m:
                fmt = PROP_TYPE.get(m.group(1))
                if fmt is None:
                    raise ValueError(f'未知 PLY 属性类型: {m.group(1)}')
                dt.append((m.group(2), fmt))
        if not dt:
            raise ValueError('PLY 头部未解析到属性')
        start = header.index(b'end_header') + len(b'end_header') + 1
        f.seek(start)
        nbytes = cnt * sum(np.dtype(t).itemsize for _, t in dt)
        buf = f.read(nbytes)
        arr = np.frombuffer(buf, dtype=np.dtype(dt), count=cnt)
        return (arr['x'].astype(np.float64),
                arr['y'].astype(np.float64),
                arr['z'].astype(np.float64))


def predict(bound):
    he = math.sqrt(sum(((bound['max'][i] - bound['min'][i]) / 2) ** 2 for i in range(3)))
    # createFrameCamera 用 fov 默认 75 -> sin(75/180*pi*0.5)
    dist = he / math.sin(75 / 180 * math.pi * 0.5)
    return he, dist


def main():
    ap = argparse.ArgumentParser(description='收缩 LOD tree.bound 到真实点云范围（C1 修复）')
    ap.add_argument('--model-dir', required=True, help='含 lod-meta.json 与 output.ply 的模型目录')
    ap.add_argument('--lo', type=float, default=2.0, help='低百分位（剔除下离群）')
    ap.add_argument('--hi', type=float, default=98.0, help='高百分位（剔除上离群）')
    ap.add_argument('--no-backup', action='store_true', help='不备份（不推荐）')
    ap.add_argument('--apply', action='store_true', help='真正写入；缺省仅 dry-run 打印计划')
    args = ap.parse_args()

    meta = os.path.join(args.model_dir, 'lod-meta.json')
    if not os.path.exists(meta):
        print('ERROR: 找不到', meta); sys.exit(1)
    ply = find_ply(args.model_dir)
    if not ply:
        print('ERROR: 找不到 output.ply'); sys.exit(1)

    x, y, z = read_ply_xyz(ply)

    def clip(a, lo, hi):
        return float(np.percentile(a, lo)), float(np.percentile(a, hi))

    xmin, xmax = clip(x, args.lo, args.hi)
    ymin, ymax = clip(y, args.lo, args.hi)
    zmin, zmax = clip(z, args.lo, args.hi)
    new_min = [xmin, ymin, zmin]
    new_max = [xmax, ymax, zmax]

    with open(meta) as f:
        data = json.load(f)
    old = data['tree']['bound']
    ohe, od = predict(old)
    nhe, nd = predict({'min': new_min, 'max': new_max})

    print(f'PLY 点云: {len(x)} 点，取景基准保留约 {args.hi - args.lo:.0f}%')
    print(f'OLD bound: min={old["min"]} max={old["max"]}  halfExt={ohe:.2f} 预测取景距离={od:.1f}')
    print(f'NEW bound: min={[round(v,2) for v in new_min]} max={[round(v,2) for v in new_max]}  halfExt={nhe:.2f} 预测取景距离={nd:.1f}')
    print(f'取景距离变化: {od:.1f} -> {nd:.1f} ({(nd-od)/od*100:+.0f}%)')

    if not args.apply:
        print('\n[DRY-RUN] 未写入。加 --apply 执行（默认自动备份）。')
        return

    if not args.no_backup:
        bak = meta + '.bak-c1'
        shutil.copy2(meta, bak)
        print(f'已备份 -> {bak}')

    data['tree']['bound']['min'] = new_min
    data['tree']['bound']['max'] = new_max
    with open(meta, 'w') as f:
        json.dump(data, f, indent=2)
    print('已写入', meta)


if __name__ == '__main__':
    main()
