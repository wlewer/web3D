"""PLY 坐标重规范化：过滤离群 floaters + position-only 缩放（保持 splat scale 不变）。

背景（2026-10-13「萎缩一团」实锤）：
  壁炉客厅 PLY 99.9% 内容在 ±(6,0.7,25) 盒内，但离群 floaters 撑爆 bbox 到 ±244；
  splat 中位尺度 5mm 在 30 单位世界里=亚像素 ⇒ 任何正确渲染器都显示模糊一团。
  7 月缩略图清晰 = 旧引擎线性解码（等效坐标压缩+边缘钳制）的产物。
  修复：按百分位盒过滤离群 + 坐标除以 scale 因子（不动 scale_* 属性）⇒ 密度恢复正常。

用法：python normalize-ply.py <in.ply> <out.ply> [--scale 6] [--keep-lo 0.001] [--keep-hi 0.999] [--margin 0.5] [--target-ratio 0.0012]
  --scale N          固定 position-only 缩放因子（坐标除以 N，scale_* 属性不动）
  --target-ratio R   按「splat中位尺度/内容half」目标比自动算缩放因子（覆盖 --scale）
"""
import struct
import sys
import math


def parse_header(f):
    head = b''
    while b'end_header' not in head:
        chunk = f.read(1)
        if not chunk:
            raise ValueError('bad ply: no end_header')
        head += chunk
    text = head.decode('ascii', errors='ignore')
    lines = text.splitlines()
    n = None
    fmt = 'binary_little_endian'
    props = []
    for ln in lines:
        if ln.startswith('element vertex'):
            n = int(ln.split()[-1])
        elif ln.startswith('format'):
            fmt = ln.split()[1]
    if fmt != 'binary_little_endian':
        raise ValueError('only binary_little_endian supported, got ' + fmt)
    # property 顺序（假设 x,y,z 前三，全 float32）
    in_vertex = False
    for ln in lines:
        if ln.startswith('element') and not ln.startswith('element vertex'):
            in_vertex = False
        if ln.startswith('element vertex'):
            in_vertex = True
            continue
        if in_vertex and ln.startswith('property'):
            props.append(ln.split()[1])
    if n is None or len(props) < 3:
        raise ValueError('bad ply header')
    return head, n, props


def main():
    src, dst = sys.argv[1], sys.argv[2]
    scale = 6.0
    lo_q, hi_q, margin = 0.001, 0.999, 0.5
    target_ratio = None
    args = sys.argv[3:]
    for i in range(0, len(args) - 1, 2):
        k, v = args[i], args[i + 1]
        if k == '--scale':
            scale = float(v)
        elif k == '--keep-lo':
            lo_q = float(v)
        elif k == '--keep-hi':
            hi_q = float(v)
        elif k == '--margin':
            margin = float(v)
        elif k == '--target-ratio':
            target_ratio = float(v)
    rec = 4 * 0  # placeholder
    with open(src, 'rb') as f:
        head, n, props = parse_header(f)
        f.read(1)  # newline after end_header
        rec = 4 * len(props)
        # 第一遍：坐标百分位 + scale 分布
        xs, ys, zs, sc = [], [], [], []
        CH = 8192
        while True:
            buf = f.read(rec * CH)
            if not buf:
                break
            cnt = len(buf) // rec
            for i in range(cnt):
                x, y, z, s0 = struct.unpack_from('<4f', buf, i * rec)
                xs.append(x)
                ys.append(y)
                zs.append(z)
                sc.append(s0)
        def pct(a, q):
            a = sorted(a)
            return a[min(len(a) - 1, int(len(a) * q))]
        blo = [pct(xs, lo_q), pct(ys, lo_q), pct(zs, lo_q)]
        bhi = [pct(xs, hi_q), pct(ys, hi_q), pct(zs, hi_q)]
        box = []
        for i in range(3):
            m = (bhi[i] - blo[i]) * margin
            box.append((blo[i] - m, bhi[i] + m))
        # 目标密度比自动缩放：F = target_ratio × half / splat中位
        if target_ratio:
            half = math.hypot(bhi[0] - blo[0], bhi[1] - blo[1], bhi[2] - blo[2]) / 2
            smed = math.exp(pct(sc, 0.5))
            if half > 0 and smed > 0:
                scale = max(1.0, target_ratio * half / smed)
        print(f'keep box: x[{box[0][0]:.1f},{box[0][1]:.1f}] y[{box[1][0]:.1f},{box[1][1]:.1f}] z[{box[2][0]:.1f},{box[2][1]:.1f}] scale=/{scale:.2f}')
        # 第二遍：过滤 + 缩放写出
        f.seek(len(head) + 1)
        kept = 0
        with open(dst, 'wb') as out:
            # 头部：改 count 后写（先收集 kept 再回头写 count 不可行→先写占位）
            out.write(head + b'\n')
            while True:
                buf = f.read(rec * CH)
                if not buf:
                    break
                cnt = len(buf) // rec
                for i in range(cnt):
                    off = i * rec
                    x, y, z = struct.unpack_from('<3f', buf, off)
                    if not (box[0][0] <= x <= box[0][1] and box[1][0] <= y <= box[1][1] and box[2][0] <= z <= box[2][1]):
                        continue
                    rec_bytes = bytearray(buf[off:off + rec])
                    struct.pack_into('<3f', rec_bytes, 0, x / scale, y / scale, z / scale)
                    out.write(rec_bytes)
                    kept += 1
        # 回填 count（头部现为 head + '\n'，重写时保持同长度结构）
        with open(dst, 'r+b') as out:
            h = out.read(len(head) + 1)
            lines = h.split(b'\n')
            for idx, ln in enumerate(lines):
                if ln.startswith(b'element vertex'):
                    # 位数不足时补空格保持头部字节长度（防止二进制区错位）
                    lines[idx] = b'element vertex ' + str(kept).ljust(len(str(n))).encode()
                    break
            out.seek(0)
            out.write(b'\n'.join(lines))
    print(f'kept {kept}/{n} ({100.0*kept/n:.2f}%) → {dst}')


if __name__ == '__main__':
    main()
