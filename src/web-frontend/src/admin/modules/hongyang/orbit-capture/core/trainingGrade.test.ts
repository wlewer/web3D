import { describe, expect, it } from 'vitest';
import { assessTrainingGrade, TRAINING_GRADE_SPEC } from './trainingGrade';

const base = {
  cameraCount: 24,
  tierCount: 4,
  width: 1920,
  height: 1080,
  fps: 10,
  durationSec: 2,
  minOverlap: 0.24,
  motionSource: 'skeletal' as const,
  sync: 'virtual' as const,
  qualityPassRate: 1,
};

describe('trainingGrade 4DGS 素材门禁', () => {
  it('当前默认 24 台/4 层/1080p/10fps/2s/24% → T1', () => {
    const r = assessTrainingGrade(base);
    expect(r.grade).toBe('T1');
    expect(r.blockers).toEqual([]);
  });

  it('24 台/15fps/5s/24% → T2（旗舰训练级）', () => {
    const r = assessTrainingGrade({ ...base, fps: 15, durationSec: 5 });
    expect(r.grade).toBe('T2');
  });

  it('1080×1920 竖屏 1080p 与 1920×1080 同等判 T1', () => {
    const r = assessTrainingGrade({ ...base, width: 1080, height: 1920 });
    expect(r.grade).toBe('T1');
  });

  it('配置 2s 但 clip 只有 1.83s → 有效运动不足，降 T0', () => {
    const r = assessTrainingGrade({ ...base, effectiveMotionSec: 1.833 });
    expect(r.grade).toBe('T0');
    expect(r.warnings.join(' ')).toContain('有效运动时长未达 T1');
    expect(r.warnings.join(' ')).toContain('尾段保持末姿态');
    expect(r.metrics.motionDurationSec).toBe(1.833);
  });

  it('4 台旧包 → reject，不允许冒充任何质量档', () => {
    const r = assessTrainingGrade({ ...base, cameraCount: 4, tierCount: 2, width: 1280, height: 720 });
    expect(r.grade).toBe('reject');
    expect(r.blockers.join(' ')).toContain('机位不足');
  });

  it('8 台/720p/2s → T0（只做管线烟测）', () => {
    const r = assessTrainingGrade({ ...base, cameraCount: 8, tierCount: 2, width: 1280, height: 720 });
    expect(r.grade).toBe('T0');
    expect(r.warnings.join(' ')).toContain('机位未达 T1');
  });

  it('程序化运动即使 24 台/15fps/5s 也只能 T0', () => {
    const r = assessTrainingGrade({ ...base, fps: 15, durationSec: 5, motionSource: 'procedural' });
    expect(r.grade).toBe('T0');
    expect(r.warnings.join(' ')).toContain('procedural');
  });

  it('缺少取景质检 → 降级 T0', () => {
    const r = assessTrainingGrade({ ...base, fps: 15, durationSec: 5, qualityPassRate: null });
    expect(r.grade).toBe('T0');
    expect(r.warnings.join(' ')).toContain('缺少取景质检');
  });

  it('层内重叠 10% 不得判 T1/T2', () => {
    const r = assessTrainingGrade({ ...base, minOverlap: 0.1, fps: 15, durationSec: 5 });
    expect(r.grade).toBe('T0');
    expect(r.warnings.join(' ')).toContain('重叠');
  });

  it('静态无时间维度 → reject', () => {
    const r = assessTrainingGrade({ ...base, motionSource: 'static' });
    expect(r.grade).toBe('reject');
  });

  it('单机位独立包 → reject', () => {
    const r = assessTrainingGrade({ ...base, isPerCameraView: true });
    expect(r.grade).toBe('reject');
  });

  it('规格常量：T2 高于 T1 高于 T0', () => {
    expect(TRAINING_GRADE_SPEC.T2.minCameras).toBeGreaterThanOrEqual(TRAINING_GRADE_SPEC.T1.minCameras);
    expect(TRAINING_GRADE_SPEC.T1.minCameras).toBeGreaterThan(TRAINING_GRADE_SPEC.T0.minCameras);
  });
});
