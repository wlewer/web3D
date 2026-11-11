import { describe, it, expect } from 'vitest';
import { fitPlaneNormal, ransacPlaneNormal, nearestBoxFaceNormal, faceToward, type Pt3 } from './splatNormals';

/** 确定性伪随机 */
function rng(seed = 1) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** 旋转后的平面：法线 n，过原点，切向 u/v 随机铺点 */
function planePoints(n: Pt3, count: number, spread = 1, noise = 0, seed = 7): Pt3[] {
  const r = rng(seed);
  const u = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const t1: Pt3 = [
    u[1] * n[2] - u[2] * n[1],
    u[2] * n[0] - u[0] * n[2],
    u[0] * n[1] - u[1] * n[0],
  ];
  const l1 = Math.hypot(...t1);
  const a: Pt3 = [t1[0] / l1, t1[1] / l1, t1[2] / l1];
  const b: Pt3 = [
    n[1] * a[2] - n[2] * a[1],
    n[2] * a[0] - n[0] * a[2],
    n[0] * a[1] - n[1] * a[0],
  ];
  const out: Pt3[] = [];
  for (let i = 0; i < count; i++) {
    const s = (r() - 0.5) * spread;
    const t = (r() - 0.5) * spread;
    const j = (r() - 0.5) * noise * 2;
    out.push([a[0] * s + b[0] * t + n[0] * j, a[1] * s + b[1] * t + n[1] * j, a[2] * s + b[2] * t + n[2] * j]);
  }
  return out;
}

const close = (a: Pt3, b: Pt3, eps = 0.12) => Math.abs(a[0] * b[0] + a[1] * b[1] + a[2] * b[2]) > 1 - eps;

describe('fitPlaneNormal（最小二乘）', () => {
  it('水平面 → 法线 ±Y，平面度极小', () => {
    const fit = fitPlaneNormal(planePoints([0, 1, 0], 200, 1, 0.005));
    expect(fit).not.toBeNull();
    expect(close(fit!.normal, [0, 1, 0])).toBe(true);
    expect(fit!.planarity).toBeLessThan(0.02);
  });

  it('斜面法线正确', () => {
    const n: Pt3 = [0.6, 0, 0.8]; // 单位向量
    const fit = fitPlaneNormal(planePoints(n, 300, 1.2, 0.004));
    expect(fit).not.toBeNull();
    expect(close(fit!.normal, n)).toBe(true);
  });

  it('点太少 → null', () => {
    expect(fitPlaneNormal(planePoints([0, 0, 1], 5))).toBeNull();
  });

  it('各向同性点云（球壳随机）→ 平面度不达标 → null', () => {
    const r = rng(3);
    const pts: Pt3[] = [];
    for (let i = 0; i < 200; i++) {
      const th = r() * Math.PI * 2;
      const ph = Math.acos(2 * r() - 1);
      pts.push([Math.sin(ph) * Math.cos(th), Math.cos(ph), Math.sin(ph) * Math.sin(th)]);
    }
    expect(fitPlaneNormal(pts)).toBeNull();
  });
});

describe('ransacPlaneNormal（贴墙主算法）', () => {
  it('平面 + 30% 远飞点：仍贴回平面法线（PCA 做不到）', () => {
    const plane = planePoints([0, 0, 1], 200, 1, 0.004);
    const r = rng(11);
    const noise: Pt3[] = [];
    for (let i = 0; i < 90; i++) noise.push([(r() - 0.5) * 4, (r() - 0.5) * 4, (r() - 0.5) * 4]);
    const fit = ransacPlaneNormal([...plane, ...noise], 0.03);
    expect(fit).not.toBeNull();
    expect(close(fit!.normal, [0, 0, 1])).toBe(true);
  });

  it('墙角两片墙：返回点数更多那面墙的法线', () => {
    // 主体墙 z=0（200 点），次要墙 x=0（80 点）
    const main = planePoints([0, 0, 1], 200, 1, 0.004);
    const side = planePoints([1, 0, 0], 80, 1, 0.004, 5);
    const fit = ransacPlaneNormal([...main, ...side], 0.03);
    expect(fit).not.toBeNull();
    expect(close(fit!.normal, [0, 0, 1])).toBe(true);
  });

  it('全是散点 → null', () => {
    const r = rng(5);
    const pts: Pt3[] = [];
    for (let i = 0; i < 300; i++) pts.push([r() * 2, r() * 2, r() * 2]);
    expect(ransacPlaneNormal(pts, 0.02)).toBeNull();
  });

  it('确定性：同一点集同一次数结果一致', () => {
    const pts = planePoints([0.3, 0, 0.95], 150, 1, 0.01);
    const a = ransacPlaneNormal(pts, 0.03);
    const b = ransacPlaneNormal(pts, 0.03);
    expect(a!.normal).toEqual(b!.normal);
  });
});

describe('nearestBoxFaceNormal / faceToward', () => {
  it('贴内壁的点：最近面法线朝盒内', () => {
    const box = { min: [-2, 0, -3] as Pt3, max: [2, 3, 3] as Pt3 };
    const r = nearestBoxFaceNormal([1.9, 1.5, 0.2], box, 0.5);
    expect(r).not.toBeNull();
    expect(r!.normal).toEqual([-1, 0, 0]); // 贴 +X 面 → 法线朝 -X（盒内）
  });

  it('远离任何面 → null（不硬贴）', () => {
    const box = { min: [-2, 0, -3] as Pt3, max: [2, 3, 3] as Pt3 };
    expect(nearestBoxFaceNormal([0, 1.5, 0], box, 0.5)).toBeNull();
  });

  it('法线翻向观察者', () => {
    const flipped = faceToward([0, 0, -1], [0, 0, 0], [0, 0, 5]);
    expect(flipped).toEqual([0, 0, 1]);
  });
});
