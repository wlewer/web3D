/**
 * fenceVolume 单测 —— 电子围栏进出判据
 * ============================================================================
 * 钉两件事：
 *   ① 凹形轮廓判对（厂区围栏经常绕开一台设备，凸性假设会把凹进去那块判成"在外面"）；
 *   ② 滞回真的能防抖 —— 这是 M5 验收项「1s 内状态翻转次数 ≤ 1」的数学前提。
 *
 * @date 2026-11-07
 */
import { describe, expect, it } from 'vitest';
import { FenceTracker, insideFence, isUsableRing, pointInRing, type FenceVolume } from './fenceVolume';

/** 凹形（L 形）轮廓：右上缺角 */
const L: Array<[number, number]> = [[0, 0], [4, 0], [4, 2], [2, 2], [2, 4], [0, 4]];

describe('pointInRing', () => {
  it('★ 凹进去的缺角必须判"在外面"（凸包假设会误判成里面）', () => {
    expect(pointInRing(3, 3, L)).toBe(false);   // 缺角区域
    expect(pointInRing(1, 3, L)).toBe(true);    // 竖臂
    expect(pointInRing(3, 1, L)).toBe(true);    // 横臂
  });

  it('边界外远处恒为 false', () => {
    expect(pointInRing(-10, -10, L)).toBe(false);
    expect(pointInRing(100, 100, L)).toBe(false);
  });

  it('退化轮廓（<3 点 / 重复点 / NaN）不抛错，一律判 false', () => {
    expect(pointInRing(1, 1, [])).toBe(false);
    expect(pointInRing(1, 1, [[0, 0], [1, 1]])).toBe(false);
    expect(isUsableRing([[0, 0], [1, 1], [1, 1]])).toBe(false);   // 三点里有重复 → 实际只有 2 个顶点
    expect(isUsableRing([[0, 0], [1, 1], Number.NaN, [2, 2]] as never)).toBe(false);
    expect(isUsableRing(L)).toBe(true);
  });
});

describe('insideFence 高度区间', () => {
  const fence: FenceVolume = { id: 'f', ring: L, yRange: [0, 3] };

  it('同一平面坐标，高度出区间即不算进入（二楼走过一楼上方不误报）', () => {
    expect(insideFence(fence, [1, 1.5, 1])).toBe(true);
    expect(insideFence(fence, [1, 8, 1])).toBe(false);
  });

  it('yRange 写反也按 min/max 解释', () => {
    const flipped: FenceVolume = { id: 'f2', ring: L, yRange: [3, 0] };
    expect(insideFence(flipped, [1, 1, 1])).toBe(true);
  });
});

describe('FenceTracker 滞回', () => {
  const mk = (): FenceTracker => new FenceTracker([{ id: 'gas', name: '煤气区域', ring: L, hysteresisM: 0.6 }]);

  it('进入/离开都只报**边沿**一次（重复同状态不再报）', () => {
    const t = mk();
    expect(t.update([1, 1, 1])).toEqual({ entered: ['gas'], exited: [] });
    expect(t.update([1, 1, 1])).toEqual({ entered: [], exited: [] });
    expect(t.update([100, 1, 100])).toEqual({ entered: [], exited: ['gas'] });
    expect(t.update([100, 1, 100])).toEqual({ entered: [], exited: [] });
  });

  it('★ 边界线上抖动不翻转：进入后在边界附近小幅来回，状态必须保持 IN', () => {
    const t = mk();
    t.update([1, 1, 1]);                       // 明确进入
    let flips = 0;
    let prev: boolean = true;
    // 沿 z 方向在 x=1.9（贴近凹角边界）抖动 60 次 ≈ 1 秒
    for (let i = 0; i < 60; i += 1) {
      const z = 1.9 + (i % 2) * 0.05;
      const { entered, exited } = t.update([1, 1, z]);
      const now: boolean = entered.length > 0 ? true : exited.length > 0 ? false : prev;
      if (now !== prev) flips += 1;
      prev = now;
    }
    expect(flips).toBe(0);
  });

  it('真正走开（越过滞回带）仍能解除', () => {
    const t = mk();
    t.update([1, 1, 1]);
    // 凹角外侧 0.2m：仍在滞回带内 → 保持 IN
    expect(t.update([2.2, 1, 3]).exited).toEqual([]);
    // 远处 → 解除
    expect(t.update([20, 1, 20]).exited).toEqual(['gas']);
  });

  it('active() 用于初始化：开局就在里面也要标记为 IN（否则会漏报"进来时已经在里面"）', () => {
    const t = mk();
    expect(t.active([1, 1, 1])).toEqual(['gas']);
    // 初始化后再走开，应正常报 exited
    expect(t.update([20, 1, 20]).exited).toEqual(['gas']);
  });

  it('非法轮廓的围栏永不触发，也不抛错（编排器落点不足 3 个点时的真实形态）', () => {
    const t = new FenceTracker([{ id: 'bad', ring: [[0, 0], [1, 1]] }]);
    expect(t.update([0.5, 0, 0.5])).toEqual({ entered: [], exited: [] });
  });
});
