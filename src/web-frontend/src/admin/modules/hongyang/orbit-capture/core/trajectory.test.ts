import { describe, it, expect } from 'vitest';
import { ringOverlap } from './trajectory';

describe('ringOverlap 按实际方位跨度计算', () => {
  it('整圈 360° 保持原口径（36 张 ≈ 87%）', () => {
    expect(ringOverlap(36, 50, 16 / 9)).toBeCloseTo(1 - 10 / 79.3203, 3);
  });

  it('半圈 180° 步进减半，重叠率显著更高', () => {
    const half = ringOverlap(36, 50, 16 / 9, 180);
    const full = ringOverlap(36, 50, 16 / 9, 360);
    expect(half).toBeGreaterThan(full);
    expect(half).toBeCloseTo(1 - 5 / 79.3203, 3);
  });

  it('半圈 18 张与整圈 36 张的单步弧长相同 → 重叠率相同', () => {
    expect(ringOverlap(18, 50, 16 / 9, 180)).toBeCloseTo(ringOverlap(36, 50, 16 / 9, 360), 6);
  });
});
