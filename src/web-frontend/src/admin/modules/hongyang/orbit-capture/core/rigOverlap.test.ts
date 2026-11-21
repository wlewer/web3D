import { describe, it, expect } from 'vitest';
import { buildRigCameras, domeTierQuota, rigTierOverlap } from './rig';

const cam = (azimuthDeg: number, elevationDeg: number, enabled = true) => ({
  azimuthDeg, elevationDeg, distanceScale: 1, enabled,
});
const hfov = (Math.atan(Math.tan((50 * Math.PI) / 360) * (16 / 9)) * 360) / Math.PI;

describe('rigTierOverlap 4D 层内重叠', () => {
  it('按俯仰分层，6 台均匀 → 1 - 60/hfov', () => {
    const r = rigTierOverlap([0, 60, 120, 180, 240, 300].map((a) => cam(a, 0)), 50, 16 / 9);
    expect(r).toHaveLength(1);
    expect(r[0].count).toBe(6);
    expect(r[0].elevationDeg).toBe(0);
    expect(r[0].overlap).toBeCloseTo(1 - 60 / hfov, 3);
  });

  it('层内挤在一侧时按最大间隔判定（不按平均）', () => {
    const r = rigTierOverlap([0, 20, 40, 60].map((a) => cam(a, 45)), 50, 16 / 9);
    // 最大间隔 300° > hfov → 重叠为 0，而不是平均值算出的"看起来还行"
    expect(r[0].overlap).toBe(0);
  });

  it('停用机位不参与统计', () => {
    const r = rigTierOverlap([cam(0, 0), cam(90, 0), cam(180, 0), cam(270, 0, false)], 50, 16 / 9);
    expect(r[0].count).toBe(3);
  });

  it('层按俯仰从低到高排序', () => {
    const r = rigTierOverlap([cam(0, 45), cam(0, -15)], 50, 16 / 9);
    expect(r.map((x) => x.elevationDeg)).toEqual([-15, 45]);
  });

  it('配额下限：10 台 2 层不再出现 4 台的零重叠层', () => {
    expect(domeTierQuota(10, [0, 45])).toEqual([5, 5]);
    const cams = buildRigCameras('dome', 10, -15, 30, 0, 60);
    const counts = [0, 1].map((t) => cams.filter((c) => c.elevationDeg === (t === 0 ? -15 : 60)).length);
    expect(Math.min(...counts)).toBeGreaterThanOrEqual(5);
  });

  it('配额下限：12 台 2 层均衡为 6/6，层重叠约 24%', () => {
    expect(domeTierQuota(12, [0, 45])).toEqual([6, 6]);
    const cams = buildRigCameras('dome', 12, -15, 30, 0, 60);
    const ov = rigTierOverlap(cams, 50, 16 / 9);
    expect(Math.min(...ov.map((x) => x.overlap))).toBeCloseTo(1 - 60 / hfov, 3);
  });

  it('8 台 2 层仍是 4/4（平均不足 5 台时退回可行下限）', () => {
    expect(domeTierQuota(8, [0, 45])).toEqual([4, 4]);
  });
});
