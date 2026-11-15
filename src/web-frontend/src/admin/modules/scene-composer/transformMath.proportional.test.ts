/** 面板等比缩放：两轴同系数，越域时同收同放（不出现单轴拉长/压短） */
import { describe, it, expect } from 'vitest';
import { proportionalPanelSize } from './transformMath';

const ratio = (r: { w: number; h: number }) => r.w / r.h;

describe('proportionalPanelSize', () => {
  it('普通放大/缩小：宽高比保持不变', () => {
    const base = { w: 0.9, h: 0.7 };
    for (const k of [0.5, 1, 1.25, 1.8]) {
      const r = proportionalPanelSize(base.w, base.h, k);
      expect(r.w).toBeCloseTo(0.9 * k, 3);
      expect(r.h).toBeCloseTo(0.7 * k, 3);
      expect(ratio(r)).toBeCloseTo(ratio(base), 6);
    }
  });

  it('超上限：两轴同收，比例不破（w≤1000 / h≤600）', () => {
    const base = { w: 0.6, h: 0.36 };
    const r = proportionalPanelSize(base.w, base.h, 1e6);
    expect(r.w).toBeLessThanOrEqual(1000.001);
    expect(r.h).toBeLessThanOrEqual(600.001);
    expect(ratio(r)).toBeCloseTo(ratio(base), 5);
  });

  it('超下限：两轴同收，最小 w≥0.05 / h≥0.02', () => {
    const base = { w: 0.6, h: 0.36 };
    const r = proportionalPanelSize(base.w, base.h, 1e-6);
    expect(r.w).toBeGreaterThanOrEqual(0.0499);
    expect(r.h).toBeGreaterThanOrEqual(0.0199);
    expect(ratio(r)).toBeCloseTo(ratio(base), 5);
  });

  it('非法 k 回退 1 倍', () => {
    const r = proportionalPanelSize(0.9, 0.7, Number.NaN);
    expect(r.w).toBeCloseTo(0.9, 3);
    expect(r.h).toBeCloseTo(0.7, 3);
  });
});
