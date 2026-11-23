import { describe, expect, it } from 'vitest';
import { checkActorHeight, scaleFixRatio } from './actorPreflight';

describe('checkActorHeight', () => {
  it('比例在 0.5–2.0 内通过', () => {
    expect(checkActorHeight(1.8, 1.8).ok).toBe(true);
    expect(checkActorHeight(2.7, 1.8).ok).toBe(true);
    expect(checkActorHeight(1.0, 1.8).ok).toBe(true);
  });

  it('过大/过小给出可读原因', () => {
    const big = checkActorHeight(10, 1.8);
    expect(big.ok).toBe(false);
    expect(big.message).toContain('偏大');
    const small = checkActorHeight(0.1, 1.8);
    expect(small.ok).toBe(false);
    expect(small.message).toContain('偏小');
  });

  it('非法值不告警', () => {
    expect(checkActorHeight(0, 1.8).ok).toBe(true);
    expect(checkActorHeight(1.8, NaN).ok).toBe(true);
  });
});

describe('scaleFixRatio', () => {
  it('偏大/偏小给出对应缩放', () => {
    expect(scaleFixRatio(3.6, 1.8)).toBeCloseTo(0.5);
    expect(scaleFixRatio(0.9, 1.8)).toBeCloseTo(2);
  });
  it('非法与极端值返回 null', () => {
    expect(scaleFixRatio(0, 1.8)).toBeNull();
    expect(scaleFixRatio(1.8, 0)).toBeNull();
    expect(scaleFixRatio(0.01, 1.8)).toBeNull();
  });
});
