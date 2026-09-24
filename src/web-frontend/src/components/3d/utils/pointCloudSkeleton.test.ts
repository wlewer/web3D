/**
 * pointCloudSkeleton 单测 —— PLY/.splat 布局解析 + 骨架增量解析（2026-09-24）
 *
 * ★ 夹具直接在内存构造二进制 PLY（与 OpenSplat/3DGS 导出格式同构），
 *   验证「边下边解析」管线的数据正确性——这是渐进加载的地基，公式错一处全链偏移。
 */
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import {
  PointCloudSkeleton,
  parsePlyLayout,
  splatLayout,
} from './pointCloudSkeleton';

/** 构造 3 顶点二进制小端 PLY（x/y/z float + f_dc_0..2 float，24B/点） */
function makePly(): Uint8Array {
  const header = [
    'ply',
    'format binary_little_endian 1.0',
    'element vertex 3',
    'property float x',
    'property float y',
    'property float z',
    'property float f_dc_0',
    'property float f_dc_1',
    'property float f_dc_2',
    'end_header',
    '',
  ].join('\n');
  const head = new TextEncoder().encode(header);
  const body = new Float32Array([
    // x      y      z      dc0    dc1    dc2
    1.0, 2.0, 3.0, 0.0, 0.5, -0.5,
    -1.5, 0.0, 0.5, 1.0, -1.0, 0.25,
    0.25, -2.0, 4.0, -0.25, 0.75, 0.0,
  ]);
  const out = new Uint8Array(head.length + body.byteLength);
  out.set(head, 0);
  out.set(new Uint8Array(body.buffer), head.length);
  return out;
}

describe('parsePlyLayout', () => {
  it('完整头 → 布局正确（点数/步长/坐标/颜色）', () => {
    const layout = parsePlyLayout(makePly());
    expect(layout).not.toBe('pending');
    expect(layout).not.toBeNull();
    if (!layout || layout === 'pending') return;
    expect(layout.count).toBe(3);
    expect(layout.stride).toBe(24);          // 6 × float32
    const dv = new DataView(makePly().buffer);
    const base = layout.dataStart;
    expect(layout.readX(dv, base)).toBeCloseTo(1.0);
    expect(layout.readY(dv, base)).toBeCloseTo(2.0);
    expect(layout.readZ(dv, base)).toBeCloseTo(3.0);
    // f_dc → rgb = 0.5 + 0.282095·v（SH DC 惯例）
    const [r, g, b] = layout.readRGB!(dv, base);
    expect(r).toBeCloseTo(0.5);
    expect(g).toBeCloseTo(0.5 + 0.282095 * 0.5, 5);
    expect(b).toBeCloseTo(0.5 - 0.282095 * 0.5, 5);
  });

  it('头被截断 → pending（渐进下载继续等）', () => {
    const truncated = makePly().subarray(0, 30);
    expect(parsePlyLayout(truncated)).toBe('pending');
  });

  it('非 PLY / ascii PLY / 缺坐标 → null（骨架降级为整包）', () => {
    expect(parsePlyLayout(new TextEncoder().encode('not a ply at all'))).toBeNull();
    const ascii = new TextEncoder().encode('ply\nformat ascii 1.0\nelement vertex 1\nproperty float x\nproperty float y\nproperty float z\nend_header\n');
    expect(parsePlyLayout(ascii)).toBeNull();
    const noXyz = new TextEncoder().encode('ply\nformat binary_little_endian 1.0\nelement vertex 1\nproperty float a\nend_header\n');
    expect(parsePlyLayout(noXyz)).toBeNull();
  });
});

describe('splatLayout', () => {
  it('.splat 固定 32B 布局：坐标在前、rgba 在 28..30', () => {
    const layout = splatLayout(1);
    expect(layout.stride).toBe(32);
    const buf = new ArrayBuffer(32);
    const dv = new DataView(buf);
    dv.setFloat32(0, 1.5, true);
    dv.setFloat32(4, -2.5, true);
    dv.setFloat32(8, 3.5, true);
    dv.setUint8(28, 255);
    dv.setUint8(29, 128);
    dv.setUint8(30, 0);
    expect(layout.readX(dv, 0)).toBeCloseTo(1.5);
    expect(layout.readY(dv, 0)).toBeCloseTo(-2.5);
    expect(layout.readZ(dv, 0)).toBeCloseTo(3.5);
    expect(layout.readRGB!(dv, 0)).toEqual([1, 128 / 255, 0]);
  });
});

describe('PointCloudSkeleton（增量解析）', () => {
  it('整包一次喂入 → 点数/包围盒/drawRange 正确', () => {
    const layout = parsePlyLayout(makePly()) as Exclude<ReturnType<typeof parsePlyLayout>, 'pending' | null>;
    const sk = new PointCloudSkeleton(layout);
    const bytes = makePly();
    sk.pushBytes(bytes.subarray(layout.dataStart));
    expect(sk.parsedCount).toBe(3);
    const box = sk.getBBox();
    expect(box.isEmpty()).toBe(false);
    expect(box.min.x).toBeCloseTo(-1.5);
    expect(box.max.x).toBeCloseTo(1.0);
    expect(box.min.y).toBeCloseTo(-2.0);
    expect(box.max.y).toBeCloseTo(2.0);
    const geom = sk.points.geometry;
    expect(geom.drawRange.count).toBeGreaterThan(0);   // 节流刷新可能未到 160ms，finalize 后必然全量
    sk.finalize();
    expect(geom.drawRange.count).toBe(3);
  });

  it('跨块残缺记录：按 7 字节分片喂入也能拼出全部 3 点（24B/点）', () => {
    const layout = parsePlyLayout(makePly()) as Exclude<ReturnType<typeof parsePlyLayout>, 'pending' | null>;
    const sk = new PointCloudSkeleton(layout);
    const bytes = makePly();
    const body = bytes.subarray(layout.dataStart);
    // 逐 7 字节切片模拟最碎的分块边界
    for (let i = 0; i < body.length; i += 7) {
      sk.pushBytes(body.subarray(i, Math.min(i + 7, body.length)));
    }
    sk.finalize();
    expect(sk.parsedCount).toBe(3);
    expect(sk.getBBox().max.z).toBeCloseTo(4.0);
  });

  it('disposeNow 后再喂字节安全无副作用', () => {
    const layout = parsePlyLayout(makePly()) as Exclude<ReturnType<typeof parsePlyLayout>, 'pending' | null>;
    const sk = new PointCloudSkeleton(layout);
    sk.disposeNow();
    expect(() => sk.pushBytes(makePly())).not.toThrow();
    expect(sk.parsedCount).toBe(0);
  });

  it('points 材质为彩色模式（有 f_dc 字段时）', () => {
    const layout = parsePlyLayout(makePly()) as Exclude<ReturnType<typeof parsePlyLayout>, 'pending' | null>;
    const sk = new PointCloudSkeleton(layout);
    expect((sk.points.material as THREE.PointsMaterial).vertexColors).toBe(true);
  });
});
