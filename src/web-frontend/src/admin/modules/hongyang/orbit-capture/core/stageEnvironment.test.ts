import { describe, expect, it } from 'vitest';
import {
  DEFAULT_STAGE_ENV, HIDE_FLOOR_ON_CAPTURE, normalizeFloor, normalizeLight,
  stageFloorSpec, stageLightSpec,
} from './stageEnvironment';

describe('stageEnvironment', () => {
  it('未知/缺省回退 studio + training', () => {
    expect(normalizeFloor(undefined)).toBe('studio');
    expect(normalizeFloor('weird')).toBe('studio');
    expect(normalizeLight(undefined)).toBe('training');
    expect(normalizeLight('weird')).toBe('training');
    expect(DEFAULT_STAGE_ENV).toEqual({ floor: 'studio', lightingPreset: 'training' });
  });

  it('地面 none 不可见；三种可见地面颜色不同', () => {
    expect(stageFloorSpec('none').visible).toBe(false);
    const colors = ['studio', 'stage', 'outdoor'].map((p) => stageFloorSpec(p).color);
    expect(new Set(colors).size).toBe(3);
    expect(stageFloorSpec('studio').visible).toBe(true);
  });

  it('灯光 preset 数值单调且合理', () => {
    const training = stageLightSpec('training');
    const showcase = stageLightSpec('showcase');
    const dramatic = stageLightSpec('dramatic');
    expect(showcase.key).toBeGreaterThan(training.key);
    expect(dramatic.ambient).toBeLessThan(training.ambient);
    expect(dramatic.key).toBeGreaterThan(training.key);
  });

  it('出帧隐藏地面（保护训练 QC 口径）', () => {
    expect(HIDE_FLOOR_ON_CAPTURE).toBe(true);
  });
});
