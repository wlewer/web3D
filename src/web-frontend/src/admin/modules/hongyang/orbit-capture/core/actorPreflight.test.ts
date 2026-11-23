import { describe, expect, it } from 'vitest';
import { checkActorHeight } from './actorPreflight';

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
