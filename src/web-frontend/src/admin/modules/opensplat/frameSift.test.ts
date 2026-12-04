import { describe, expect, it } from 'vitest';
import { planSiftFilter } from './frameSift';

describe('planSiftFilter', () => {
  it('drops low-feature frames only when mixed with usable frames', () => {
    const frames = [
      { name: 'high.jpg', sift: 1200 },
      { name: 'low.jpg', sift: 420 },
      { name: 'unknown.jpg' },
      { name: 'dropped.jpg', sift: 900, dropped: true },
    ];
    const plan = planSiftFilter(frames, new Set(['excluded.jpg']), false);
    expect(plan.usable.map((f) => f.name)).toEqual(['high.jpg', 'low.jpg', 'unknown.jpg']);
    expect(plan.low.map((f) => f.name)).toEqual(['low.jpg']);
    expect(plan.excludeLow).toBe(true);
    expect([...plan.droppedNames]).toEqual(['low.jpg']);
  });

  it('keeps an all-low-feature batch (likely synthetic) and only warns', () => {
    const frames = [
      { name: 'a.jpg', sift: 320 },
      { name: 'b.jpg', sift: '410' },
    ];
    const plan = planSiftFilter(frames, new Set(), false);
    expect(plan.low).toHaveLength(2);
    expect(plan.excludeLow).toBe(false);
    expect(plan.droppedNames.size).toBe(0);
  });

  it('never filters orbit/known-pose imports', () => {
    const frames = [{ name: 'cam_1.png', sift: 210 }];
    const plan = planSiftFilter(frames, new Set(), true);
    expect(plan.low).toEqual([]);
    expect(plan.excludeLow).toBe(false);
  });
});
