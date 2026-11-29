import { describe, it, expect } from 'vitest';
import { sanitizeMotion, sanitizeOptions, sanitizeRecLike, sanitizeRig, sanitizeTrajectory } from './persistValidation';

describe('持久化快照字段校验', () => {
  it('轨迹：越界/NaN 字段回退并钳制', () => {
    const t = sanitizeTrajectory({
      mode: 'spherical', bandGapDeg: 0, samplesPerRing: 1e9,
      elevationMinDeg: 120, elevationMaxDeg: -120, fibonacciCount: 1,
      radiusScale: 99, azimuthSpanDeg: 9999, tierCount: 99,
    })!;
    expect(t.bandGapDeg).toBe(1);
    expect(t.samplesPerRing).toBe(360);
    expect([t.elevationMinDeg, t.elevationMaxDeg]).toEqual([-89, 89]);
    expect(t.fibonacciCount).toBe(8);
    expect(t.radiusScale).toBe(5);
    expect(t.azimuthSpanDeg).toBe(360);
    expect(t.tierCount).toBe(12);
  });

  it('轨迹：完全无信号对象拒绝', () => {
    expect(sanitizeTrajectory({})).toBeNull();
    expect(sanitizeTrajectory('bad')).toBeNull();
  });

  it('4D 机位：非法相机被剔除，列表为空按机位数重建且全部有限', () => {
    const r = sanitizeRig({
      layout: 'dome', cameraCount: 12, elevationDeg: 15, elevationMaxDeg: 45,
      durationSec: 2, timelineFps: 10,
      cameras: [{ id: 'a', azimuthDeg: NaN, elevationDeg: 0, distanceScale: 1, enabled: true }],
    })!;
    expect(r.cameras).toHaveLength(12);
    expect(r.cameras.every((c) => Number.isFinite(c.azimuthDeg) && Number.isFinite(c.distanceScale))).toBe(true);
    expect(r.cameraCount).toBe(12);
  });

  it('4D 机位：重复 id 去重，保留合法项', () => {
    const r = sanitizeRig({
      layout: 'ring', cameraCount: 2, cameras: [
        { id: 'cam_00', azimuthDeg: 0, elevationDeg: 0, distanceScale: 1, enabled: true },
        { id: 'cam_00', azimuthDeg: 90, elevationDeg: 0, distanceScale: 1, enabled: true },
        { id: 'cam_01', azimuthDeg: 180, elevationDeg: 0, distanceScale: 1, enabled: false },
      ],
    })!;
    expect(r.cameras.map((c) => c.id)).toEqual(['cam_00', 'cam_01']);
  });

  it('Rec：NaN 分辨率/非法 motion 处理', () => {
    const rec = sanitizeRecLike({
      mode: '4dgs', height: NaN, aspect: 'bad', format: 'webp',
      rig: { layout: 'dome', cameraCount: 8, cameras: [] },
      motion: { source: 'skeletal', clipIndex: -5, spinTurnsPerSec: 99, bobAmpRatio: 9 },
    })!;
    expect(rec.height).toBe(1080);
    expect(rec.aspect).toBe('16:9');
    expect(rec.format).toBe('png');
    expect(rec.rig.cameras).toHaveLength(8);
    expect(rec.motion.clipIndex).toBe(0);
    expect(rec.motion.spinTurnsPerSec).toBe(10);
    expect(rec.motion.bobAmpRatio).toBe(1);
    expect(sanitizeRecLike({ mode: '4dgs', motion: { source: 'bad' } })).toBeNull();
  });

  it('Options：无关键字段拒绝；旧 720p 竖屏自动提升到 1080×1920', () => {
    expect(sanitizeOptions({})).toBeNull();
    const o = sanitizeOptions({ captureHeight: 720, aspect: '9:16', format: 'jpeg', fovDeg: 50, background: '#000' })!;
    expect(o.captureHeight).toBe(1920);
    expect(o.aspect).toBe('9:16');
    expect(o.format).toBe('jpeg');
    expect(o.fovDeg).toBe(50);
    expect(o.background).toBe('#000');
  });

  it('Rec：旧 720p 会话按画幅提升，横屏到 1080、竖屏到 1920', () => {
    const base = {
      mode: '3dgs', rig: { layout: 'dome', cameraCount: 8, cameras: [] },
      motion: { source: 'static' }, height: 720,
    };
    expect(sanitizeRecLike({ ...base, aspect: '16:9' })!.height).toBe(1080);
    expect(sanitizeRecLike({ ...base, aspect: '9:16' })!.height).toBe(1920);
  });

  it('Motion：未知来源拒绝', () => {
    expect(sanitizeMotion({ source: 'nope' })).toBeNull();
    expect(sanitizeMotion({ source: 'procedural', spinTurnsPerSec: -1 })!.spinTurnsPerSec).toBe(0);
  });
});
