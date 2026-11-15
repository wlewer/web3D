import { describe, expect, it } from 'vitest';
import { buildLeaderPath } from './leaderPath';

describe('buildLeaderPath（L 形引线）', () => {
  it('两段折线：水平段 + 斜线段，末点即锚点', () => {
    const r = buildLeaderPath(100, 100, 200, 200);
    expect(r).not.toBeNull();
    // M 起点 → L 折点(与起点同 y) → L 锚点
    expect(r!.d).toBe('M 100.0 100.0 L 135.0 100.0 Q 145.0 100.0 149.8 108.8 L 200.0 200.0');
    expect(r!.dot).toEqual([200, 200]);
  });

  it('折点与起点同高（保证是 L 形而不是直线）', () => {
    const r = buildLeaderPath(0, 0, 100, 300)!;
    const ys = [...r.d.matchAll(/[ML]\s[\d.-]+\s([\d.-]+)/g)].map((m) => Number(m[1]));
    expect(ys[0]).toBe(ys[1]);
    expect(ys[2]).not.toBe(ys[0]);
  });

  it('距离太近返回 null（卡贴着锚点，不自连）', () => {
    expect(buildLeaderPath(10, 10, 12, 12)).toBeNull();
  });
});
