// P3 纯函数：动作周期推导 + 4D 时刻/机位联合求解
import { describe, it, expect } from 'vitest';
import { recommendRigTiming, buildRigCameras, domeTierGap, clampMomentsToFrames } from './rig';
import { motionPeriodSec, type MotionClip, type MotionSettings } from './motion';

describe('rig 0° 俯仰不被默认成 15°', () => {
  it('elevationDeg=0 → 底层 0°（旧实现 0||15 会变 -15°）', () => {
    const cams = buildRigCameras('dome', 12, 0, 30, 2, 45);
    const els = cams.map((c) => c.elevationDeg);
    expect(Math.min(...els)).toBe(0);
    expect(els.includes(-15)).toBe(false);
  });
  it('domeTierGap(0°) = 45°，不是 60°', () => {
    expect(domeTierGap(12, 0, 30, 2, 45)).toBe(45);
  });
});

const m = (p: Partial<MotionSettings>): MotionSettings => ({
  source: 'procedural', clipIndex: 0, spinTurnsPerSec: 0, bobAmpRatio: 0, bobHz: 0.5, ...p,
});

describe('motionPeriodSec 动作周期', () => {
  it('骨骼 clip → clip 时长', () => {
    const clips: MotionClip[] = [{ index: 0, name: 'dance', durationSec: 4.2 }];
    expect(motionPeriodSec(m({ source: 'skeletal', clipIndex: 0 }), clips)).toBeCloseTo(4.2);
  });
  it('程序化旋转 → 1/spin 秒', () => {
    expect(motionPeriodSec(m({ spinTurnsPerSec: 0.25 }), [])).toBe(4);
  });
  it('仅浮动 → 1/bobHz 秒', () => {
    expect(motionPeriodSec(m({ spinTurnsPerSec: 0, bobAmpRatio: 0.1, bobHz: 0.5 }), [])).toBe(2);
  });
  it('静态/零动态 → undefined', () => {
    expect(motionPeriodSec(m({ source: 'static' }), [])).toBeUndefined();
    expect(motionPeriodSec(m({ spinTurnsPerSec: 0, bobAmpRatio: 0 }), [])).toBeUndefined();
  });
});

describe('clampMomentsToFrames 机位锁定时的时刻钳制', () => {
  it('16 台 × 40 时刻 → 截到 30（480 帧）', () => {
    expect(clampMomentsToFrames(40, 16)).toBe(30);
    expect(clampMomentsToFrames(40, 16) * 16).toBeLessThanOrEqual(480);
  });
  it('10 台 × 40 时刻放得下', () => {
    expect(clampMomentsToFrames(40, 10)).toBe(40);
  });
  it('4 台 × 120 时刻正好 480', () => {
    expect(clampMomentsToFrames(120, 4)).toBe(120);
  });
  it('非法输入不产生 0/NaN', () => {
    expect(clampMomentsToFrames(Number.NaN, 0)).toBe(1);
    expect(Number.isFinite(clampMomentsToFrames(Number.NaN, 0))).toBe(true);
  });
});

describe('recommendRigTiming 480 帧内保住完整周期', () => {
  it('24 台 × 4s@10fps 放不下 → 12 台 × 40 时刻', () => {
    const r = recommendRigTiming(24, 4, 10);
    expect(r).toMatchObject({ cameraCount: 12, moments: 40, reducedCameras: true });
    expect(r.cameraCount * r.moments).toBeLessThanOrEqual(480);
  });
  it('12 台 × 2s@10fps 放得下 → 不降机位', () => {
    const r = recommendRigTiming(12, 2, 10);
    expect(r).toMatchObject({ cameraCount: 12, moments: 20, reducedCameras: false });
  });
  it('长周期上限 120 时刻；24 台退到 4 台', () => {
    const r = recommendRigTiming(24, 60, 10);
    expect(r.moments).toBe(120);
    expect(r.cameraCount).toBe(4);
    expect(r.cameraCount * r.moments).toBe(480);
  });
  it('极短周期至少 8 时刻', () => {
    expect(recommendRigTiming(24, 0.2, 10).moments).toBe(8);
  });
});
