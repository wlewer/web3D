import { describe, expect, it } from 'vitest';
import { boxSurfacePoints, buildTrainingRig, captureMetrics, horizontalFovDeg, presetMetrics, recommendTrainingPlan, viewsPerPoint, TRAIN_PRESETS } from './trainingCapture';
import { buildStagePoses } from '../StageCaptureAdapter';

describe('trainingCapture 取景体检（PlayCanvas 口径）', () => {
  it('50° 垂直 FOV + 16:9 → 水平 FOV ≈ 79.3°', () => {
    expect(horizontalFovDeg(50, 16 / 9)).toBeCloseTo(79.3, 1);
  });

  it('48 台 = 4 环 × 12：环内 62%、环间 60%、填充 85%，达标', () => {
    const m = presetMetrics('cpu48');
    expect(m.perRing).toBe(12);
    expect(m.azimuthStepDeg).toBe(30);
    expect(m.ringOverlap).toBeCloseTo(0.622, 2);
    expect(m.tierOverlap).toBeCloseTo(0.6, 2);
    expect(m.fill).toBeCloseTo(0.847, 2);
    expect(m.pass).toBe(true);
  });

  it('36 台 = 3 环 × 12：环内达标但环间只剩 40%，整体不达标', () => {
    const m = presetMetrics('cpu36');
    expect(m.tierOverlap).toBeCloseTo(0.4, 2);
    expect(m.pass).toBe(false);
    expect(m.checks.find((c) => c.code === 'tierOverlap')?.ok).toBe(false);
  });

  it('96 台 = 4 环 × 24：15° 步长、环内 81%，高清档', () => {
    const m = presetMetrics('hd96');
    expect(m.perRing).toBe(24);
    expect(m.azimuthStepDeg).toBe(15);
    expect(m.ringOverlap).toBeCloseTo(0.811, 2);
    expect(m.pass).toBe(true);
  });

  it('单层拍摄会被判为扁平几何风险', () => {
    const m = captureMetrics({ cams: 24, tiers: 1, lowDeg: 0, capDeg: 0, vFovDeg: 50, aspect: 16 / 9 });
    expect(m.pass).toBe(false);
    expect(m.checks.find((c) => c.code === 'tiers')?.ok).toBe(false);
  });

  it('训练阵列每环等台数，层间错开半格', () => {
    const rig = buildTrainingRig('cpu48');
    expect(rig.cameraCount).toBe(48);
    const ring0 = rig.cameras.filter((c) => c.elevationDeg === -15);
    const ringTop = rig.cameras.filter((c) => c.elevationDeg === 45);
    expect(ring0).toHaveLength(12);
    expect(ringTop).toHaveLength(12);
    expect(new Set(ring0.map((c) => c.azimuthDeg)).size).toBe(12);
    expect(ring0[0].azimuthDeg).not.toBe(ringTop[0].azimuthDeg);
  });

  it('预设机位数与标注一致', () => {
    for (const p of Object.values(TRAIN_PRESETS)) {
      const rig = buildTrainingRig(p.key);
      expect(rig.cameras).toHaveLength(p.cams);
      expect(p.cams % p.tiers).toBe(0);
    }
  });

  it('按素材大小推导默认参数：小件 1000 步 / 中件 2000 步 / 大件 1500 步', () => {
    const small = recommendTrainingPlan({ radiusM: 0.4, device: 'cpu' });
    expect(small.sizeClass).toBe('small');
    expect(small.iters).toBe(1000);
    expect(small.maxPoints).toBe(200000);
    const medium = recommendTrainingPlan({ radiusM: 2.6, device: 'cpu' });
    expect(medium.sizeClass).toBe('medium');
    expect(medium.iters).toBe(2000);
    expect(medium.cams).toBe(48);
    const large = recommendTrainingPlan({ radiusM: 4, device: 'cpu' });
    expect(large.sizeClass).toBe('large');
    expect(large.iters).toBe(1500);
    expect(recommendTrainingPlan({ radiusM: 4, device: 'gpu' }).preset).toBe('hd96');
  });

  it('26 个表面采样点，48 机位下每点至少 5 个视角可见', () => {
    const center: [number, number, number] = [0, 1.5, 0];
    const pts = boxSurfacePoints(center, 1.2);
    expect(pts).toHaveLength(26);
    const rig = buildTrainingRig('cpu48');
    const poses = buildStagePoses([], { center, radius: 1.2 }, rig, 1.0);
    const vis = viewsPerPoint(poses, pts);
    expect(vis.min).toBeGreaterThanOrEqual(5);
    expect(vis.ok).toBe(true);
  });
});
