#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""把「录制棚 3DGS ZIP + 源 GLB」转成 openSplat known-poses 训练包。

用法:
  python scripts/glb_to_training_pack.py \
    --glb "models/ztx/26/手表.glb" \
    --zip ".workbuddy/captures-watch-3dgs.zip" \
    --out-dir "models/opensplat/_imports/orbit_3d5e77a1" \
    --points 15000

产物:
  <out>/images/*.png        录制棚导出的帧（扁平化）
  <out>/poses.json          { width,height,fovDeg,images[],points{xyz,rgb} }
  <out>/meta.json           来源、帧数、种子数、bbox，供生成页/审计读取

说明:
  - 录制棚 target 是模型世界包围盒中心；脚本把 GLB 世界顶点平移到该 target，
    不缩放（录制棚未做归一化，只用原始尺寸）。
  - 种子点从 GLB 表面顶点随机抽取；颜色缺省 200（known_poses 会用图片学颜色）。
"""
import argparse
import json
import math
import random
import struct
import zipfile
from pathlib import Path

COMP = {5126: ('f', 4)}
TYPE_N = {'SCALAR': 1, 'VEC2': 2, 'VEC3': 3, 'VEC4': 4}


def mat_identity():
    return [1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0, 0, 0, 0, 0, 1.0]


def mat_mul(a, b):
    """列主序 4x4 相乘: C = A * B"""
    c = [0.0] * 16
    for col in range(4):
        for row in range(4):
            c[col * 4 + row] = sum(a[k * 4 + row] * b[col * 4 + k] for k in range(4))
    return c


def mat_trs(t, q, s):
    x, y, z, w = q
    xx, yy, zz = x * x, y * y, z * z
    xy, xz, yz = x * y, x * z, y * z
    wx, wy, wz = w * x, w * y, w * z
    r00, r01, r02 = 1 - 2 * (yy + zz), 2 * (xy - wz), 2 * (xz + wy)
    r10, r11, r12 = 2 * (xy + wz), 1 - 2 * (xx + zz), 2 * (yz - wx)
    r20, r21, r22 = 2 * (xz - wy), 2 * (yz + wx), 1 - 2 * (xx + yy)
    sx, sy, sz = s
    return [
        r00 * sx, r10 * sx, r20 * sx, 0.0,
        r01 * sy, r11 * sy, r21 * sy, 0.0,
        r02 * sz, r12 * sz, r22 * sz, 0.0,
        t[0], t[1], t[2], 1.0,
    ]


def apply_mat(m, p):
    x, y, z = p
    return (
        m[0] * x + m[4] * y + m[8] * z + m[12],
        m[1] * x + m[5] * y + m[9] * z + m[13],
        m[2] * x + m[6] * y + m[10] * z + m[14],
    )


def read_glb(path):
    data = Path(path).read_bytes()
    _, _, length = struct.unpack_from('<III', data, 0)
    off, js, binc = 12, None, None
    while off < length:
        clen, ctype = struct.unpack_from('<II', data, off)
        off += 8
        chunk = data[off:off + clen]
        off += clen
        if ctype == 0x4E4F534A:
            js = json.loads(chunk.decode('utf-8'))
        elif ctype == 0x004E4942:
            binc = chunk
    return js, binc


def accessor_vec3(js, binc, idx):
    a = js['accessors'][idx]
    bv = js['bufferViews'][a['bufferView']]
    if a.get('componentType') not in COMP:
        return []
    fmt, size = COMP[a['componentType']]
    if a.get('type') != 'VEC3':
        return []
    stride = bv.get('byteStride') or size * 3
    base = bv.get('byteOffset', 0) + a.get('byteOffset', 0)
    out = []
    for i in range(a['count']):
        o = base + i * stride
        out.append(struct.unpack_from('<' + fmt * 3, binc, o))
    return out


def world_vertices(glb_path):
    js, binc = read_glb(glb_path)
    nodes = js.get('nodes', [])
    meshes = js.get('meshes', [])
    scenes = js.get('scenes', [])
    roots = scenes[js.get('scene', 0)].get('nodes', []) if scenes else range(len(nodes))
    verts = []

    def walk(ni, parent):
        n = nodes[ni]
        local = mat_identity()
        if 'matrix' in n:
            local = [float(v) for v in n['matrix']]
        else:
            local = mat_trs(n.get('translation', [0, 0, 0]), n.get('rotation', [0, 0, 0, 1]), n.get('scale', [1, 1, 1]))
        world = mat_mul(parent, local)
        if 'mesh' in n:
            for pr in meshes[n['mesh']].get('primitives', []):
                ai = pr.get('attributes', {}).get('POSITION')
                if ai is not None:
                    for p in accessor_vec3(js, binc, ai):
                        verts.append(apply_mat(world, p))
        for c in n.get('children', []):
            walk(c, world)

    for r in roots:
        walk(r, mat_identity())
    return verts


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--glb', required=True)
    ap.add_argument('--zip', required=True)
    ap.add_argument('--out-dir', required=True)
    ap.add_argument('--points', type=int, default=15000)
    ap.add_argument('--max-frames', type=int, default=0, help='>0 时按轨迹顺序均匀抽取该数量的帧')
    args = ap.parse_args()

    out = Path(args.out_dir)
    (out / 'images').mkdir(parents=True, exist_ok=True)

    z = zipfile.ZipFile(args.zip)
    meta = json.loads(z.read('metadata.json'))
    frames = meta.get('frames') or []
    if not frames:
        raise SystemExit('ZIP metadata.json 里没有 frames')
    if args.max_frames and len(frames) > args.max_frames:
        idx = [round(i * (len(frames) - 1) / (args.max_frames - 1)) for i in range(args.max_frames)]
        frames = [frames[i] for i in dict.fromkeys(idx)]
        print(f'[pack] frames {len(meta["frames"])} -> {len(frames)} (even sample)')

    names = []
    for fr in frames:
        arc = 'images/' + fr['file'] if not fr['file'].startswith('images/') else fr['file']
        name = Path(fr['file']).name
        (out / 'images' / name).write_bytes(z.read(arc))
        names.append(name)

    verts = world_vertices(args.glb)
    if not verts:
        raise SystemExit('GLB 没有可用的 POSITION 顶点')
    mn = [min(v[i] for v in verts) for i in range(3)]
    mx = [max(v[i] for v in verts) for i in range(3)]
    center = [(mn[i] + mx[i]) / 2 for i in range(3)]
    tgt = frames[0]['target']
    shift = [tgt[i] - center[i] for i in range(3)]

    # 去重 + 抖动：原始顶点在密集网格处高度重合，直接采样会让大量高斯叠在同一点
    # （初始尺度趋零/过度重叠），表现为训练每步极慢、画面糊。
    raw_n = len(verts)
    verts = list({(round(v[0], 4), round(v[1], 4), round(v[2], 4)) for v in verts})
    diag = math.sqrt(sum((mx[i] - mn[i]) ** 2 for i in range(3)))
    jitter = max(1e-4, diag * 0.0005)
    rng = random.Random(20261126)
    print(f'[pack] verts {raw_n} -> unique {len(verts)}, jitter {jitter:.5f}')

    n = min(args.points, len(verts))
    idx = rng.sample(range(len(verts)), n)
    xyz = []
    for i in idx:
        p = verts[i]
        xyz.extend([
            round(p[0] + shift[0] + rng.uniform(-jitter, jitter), 6),
            round(p[1] + shift[1] + rng.uniform(-jitter, jitter), 6),
            round(p[2] + shift[2] + rng.uniform(-jitter, jitter), 6),
        ])

    spec = {
        'width': int(meta.get('width') or 1920),
        'height': int(meta.get('height') or 1080),
        'fovDeg': float(meta.get('fovDeg') or 50),
        'images': [
            {'name': Path(fr['file']).name, 'position': fr['position'], 'target': fr['target'], 'up': fr.get('up', [0, 1, 0])}
            for fr in frames
        ],
        'points': {'xyz': xyz, 'rgb': [200] * len(xyz)},
    }
    (out / 'poses.json').write_text(json.dumps(spec, ensure_ascii=False), encoding='utf-8')
    (out / 'meta.json').write_text(json.dumps({
        'uid': out.name,
        'source_glb': Path(args.glb).name,
        'source_zip': Path(args.zip).name,
        'frames': len(frames),
        'points': n,
        'width': spec['width'],
        'height': spec['height'],
        'fovDeg': spec['fovDeg'],
        'glb_bbox_center': [round(v, 4) for v in center],
        'target_shift': [round(v, 4) for v in shift],
    }, ensure_ascii=False, indent=2), encoding='utf-8')

    print(json.dumps({'frames': len(frames), 'points': n, 'size': [round(mx[i] - mn[i], 3) for i in range(3)],
                      'glb_center': [round(v, 3) for v in center], 'target': tgt,
                      'shift': [round(v, 3) for v in shift], 'out': str(out)}, ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
