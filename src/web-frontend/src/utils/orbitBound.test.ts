/**
 * 环绕边界几何单测（圆形/多边形统一入口）
 * 判据来源：长走廊必须能用多边形；圆形只需保持既有行为。
 */
import { describe, it, expect } from 'vitest';
import { pointInRing, nearestOnRing, clampToCircle, clampXZToBound, ringFromRect, ringCenterRadius, ringBBox } from './orbitBound';

const SQUARE: Array<[number, number]> = [[-5, -2], [5, -2], [5, 2], [-5, 2]];

describe('pointInRing', () => {
  it('角点内/外判定', () => {
    expect(pointInRing(0, 0, SQUARE)).toBe(true);
    expect(pointInRing(4.9, 1.9, SQUARE)).toBe(true);
    expect(pointInRing(6, 0, SQUARE)).toBe(false);
    expect(pointInRing(0, 3, SQUARE)).toBe(false);
  });
});

describe('nearestOnRing / clampXZToBound', () => {
  it('圆：越界沿径向收回', () => {
    const [x, z] = clampToCircle(10, 0, 0, 0, 4);
    expect(Math.hypot(x, z)).toBeCloseTo(4, 6);
    const same = clampToCircle(1, 1, 0, 0, 4);
    expect(same).toEqual([1, 1]);
  });

  it('多边形：内部不动，外部投影到最近边', () => {
    const inside = clampXZToBound(1, 0, { center: [0, 0], radius: 99, ring: SQUARE });
    expect(inside.moved).toBe(false);

    const out = clampXZToBound(8, 1, { center: [0, 0], radius: 99, ring: SQUARE });
    expect(out.moved).toBe(true);
    expect(out.x).toBeCloseTo(5, 6);   // 最近边 x=5
    expect(out.z).toBeCloseTo(1, 6);
  });

  it('多边形优先于圆（长走廊：圆够大也不该把点拉到圆上）', () => {
    const b = { center: [0, 0] as [number, number], radius: 100, ring: SQUARE };
    const p = clampXZToBound(50, 0, b);
    expect(p.x).toBeCloseTo(5, 6);     // 被多边形夹住，而不是保持在 50
  });

  it('nearestOnRing 端点/中段都正确', () => {
    const [x1] = nearestOnRing(10, 3, SQUARE);
    expect(x1).toBeCloseTo(5, 6);
    const [x2, z2] = nearestOnRing(0, -9, SQUARE);
    expect(z2).toBeCloseTo(-2, 6);
    expect(x2).toBeCloseTo(0, 6);
  });
});

describe('ringFromRect / ringCenterRadius / ringBBox', () => {
  it('矩形环四角 + 包围盒', () => {
    const ring = ringFromRect(0, 0, 8, 2);
    expect(ring).toHaveLength(4);
    expect(ringBBox(ring)).toEqual({ minX: 0, maxX: 8, minZ: 0, maxZ: 2 });
    const cr = ringCenterRadius(ring);
    expect(cr.center[0]).toBeCloseTo(4, 6);
    expect(cr.center[1]).toBeCloseTo(1, 6);
    expect(cr.radius).toBeCloseTo(Math.hypot(4, 1), 6);
  });
});
