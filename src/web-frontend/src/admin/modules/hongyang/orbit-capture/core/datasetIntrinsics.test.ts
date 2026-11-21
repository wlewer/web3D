import { describe, it, expect } from 'vitest';
import { datasetFov } from './datasetIntrinsics';

describe('datasetFov：NeRF camera_angle_x = 水平 FOV', () => {
  it('16:9 / 垂直 50° → 水平 79.3°，fx=1158', () => {
    const f = datasetFov(50, 1920, 1080);
    expect(f.vRad).toBeCloseTo(0.8727, 3);
    expect(f.hRad).toBeCloseTo(1.3848, 3); // 79.35°
    expect(f.hRad).toBeGreaterThan(f.vRad);
    expect(f.fx).toBeCloseTo(1158, 0);
    expect(f.fx).toBeCloseTo((0.5 * 1920) / Math.tan(f.hRad / 2), 6);
    expect(f.fy).toBeCloseTo(1158, 0);
  });
  it('9:16 / 垂直 50° → 水平 29.4°，fx=2059', () => {
    const f = datasetFov(50, 1080, 1920);
    expect(f.hRad).toBeCloseTo(0.513, 3); // 29.4°
    expect(f.hRad).toBeLessThan(f.vRad);
    expect(f.fx).toBeCloseTo(2059, 0);
  });
  it('水平/垂直关系与宽高比一致', () => {
    const f = datasetFov(60, 1600, 1200);
    expect(Math.tan(f.hRad / 2)).toBeCloseTo(Math.tan(f.vRad / 2) * (1600 / 1200), 6);
    expect(f.cx).toBe(800);
    expect(f.cy).toBe(600);
  });
});
