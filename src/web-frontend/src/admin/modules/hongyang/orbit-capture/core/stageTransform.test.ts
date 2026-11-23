import { describe, expect, it } from 'vitest';
import { normalizeModelTransform } from './stageTransform';

describe('normalizeModelTransform', () => {
  it('缺省/非法值回退恒等变换', () => {
    expect(normalizeModelTransform(null)).toEqual({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
    expect(normalizeModelTransform({ position: [1, 2], rotation: 'x', scale: NaN }))
      .toEqual({ position: [0, 0, 0], rotation: [0, 0, 0], scale: [1, 1, 1] });
  });

  it('数字 scale 展开为三轴；向量保持不变', () => {
    expect(normalizeModelTransform({ scale: 2 }).scale).toEqual([2, 2, 2]);
    expect(normalizeModelTransform({ rotation: [Math.PI, 0, 0], scale: [1, 2, 3] }))
      .toEqual({ position: [0, 0, 0], rotation: [Math.PI, 0, 0], scale: [1, 2, 3] });
  });
});
