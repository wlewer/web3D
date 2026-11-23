import { describe, it, expect } from 'vitest';
import { aabbFromPoints, padAabb, unionAabb, sampleTimes } from './animBounds';

describe('animBounds', () => {
  it('aabbFromPoints 取三维极值，忽略非法点', () => {
    const b = aabbFromPoints([[0, 0, 0], [1, 2, -3], [Number.NaN, 5, 5]]);
    expect(b).toEqual({ min: [0, 0, -3], max: [1, 2, 0] });
  });

  it('aabbFromPoints 空集/全非法返回 null', () => {
    expect(aabbFromPoints([])).toBeNull();
    expect(aabbFromPoints([[Infinity, 0, 0]])).toBeNull();
  });

  it('padAabb 外扩；负值按 0', () => {
    const b = padAabb({ min: [0, 0, 0], max: [1, 1, 1] }, 0.2);
    expect(b).toEqual({ min: [-0.2, -0.2, -0.2], max: [1.2, 1.2, 1.2] });
    expect(padAabb({ min: [0, 0, 0], max: [1, 1, 1] }, -1)).toEqual({ min: [0, 0, 0], max: [1, 1, 1] });
  });

  it('unionAabb 逐轴取并', () => {
    const u = unionAabb({ min: [0, 0, 0], max: [1, 1, 1] }, { min: [-1, 0.5, 0], max: [0.5, 3, 2] });
    expect(u).toEqual({ min: [-1, 0, 0], max: [1, 3, 2] });
  });

  it('sampleTimes 含首尾且等距；零时长退化为单点', () => {
    expect(sampleTimes(2, 5)).toEqual([0, 0.5, 1, 1.5, 2]);
    expect(sampleTimes(0)).toEqual([0]);
  });
});
