import { describe, expect, it } from 'vitest';
import { planRigSegments } from './segments';

describe('planRigSegments 长动作分段', () => {
  it('BrainStem 34.88s / 2s → 18 段，末段向前重叠 1.12s', () => {
    const p = planRigSegments(34.88, 2, 0, 2);
    expect(p.segments).toHaveLength(18);
    const last = p.segments[p.segments.length - 1];
    expect(last.startSec).toBeCloseTo(32.88, 6);
    expect(last.endSec).toBeCloseTo(34.88, 6);
    expect(last.effectiveSec).toBeCloseTo(2, 6);
    expect(last.overlapPrevSec).toBeCloseTo(1.12, 6);
  });

  it('5s / 2s → 3 段，最后 3~5s 与前段重叠 1s', () => {
    const p = planRigSegments(5, 2, 2, 2);
    expect(p.segments.map((x) => [x.startSec, x.endSec])).toEqual([[0, 2], [2, 4], [3, 5]]);
    expect(p.currentIndex).toBe(1);
    expect(p.segments[2].overlapPrevSec).toBe(1);
  });

  it('整倍数无尾巴不多加段', () => {
    const p = planRigSegments(6, 2, 0, 2);
    expect(p.segments.map((x) => x.startSec)).toEqual([0, 2, 4]);
    expect(p.segments.every((x) => x.effectiveSec === 2)).toBe(true);
  });

  it('非法/空输入安全', () => {
    expect(planRigSegments(0, 2).segments).toEqual([]);
    expect(planRigSegments(Number.NaN, 2).segments).toEqual([]);
  });
});
