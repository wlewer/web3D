import { describe, it, expect } from 'vitest';
import { clipCoverageAt, momentTimes, type MotionSettings } from './motion';

const skeletal: MotionSettings = { source: 'skeletal', clipIndex: 0, spinTurnsPerSec: 0.25, bobAmpRatio: 0, bobHz: 0.5 };
const clips = [{ index: 0, name: 'walk', durationSec: 1.2 }];

describe('clipCoverageAt 时间轴与 clip 覆盖', () => {
  it('时间轴长于 clip → 报出保持末姿态的秒数', () => {
    expect(clipCoverageAt(skeletal, clips, 2)).toEqual({
      clipDurationSec: 1.2, axisSec: 2, holdLastSec: 0.8,
    });
  });

  it('时间轴不超 clip → 无保持段', () => {
    expect(clipCoverageAt(skeletal, clips, 1).holdLastSec).toBe(0);
  });

  it('非骨骼来源或无 clip → 不适用', () => {
    expect(clipCoverageAt({ ...skeletal, source: 'procedural' }, clips, 2).clipDurationSec).toBeNull();
    expect(clipCoverageAt(skeletal, [], 2).clipDurationSec).toBeNull();
  });

  it('分段起始时间计入 hold 判定', () => {
    expect(clipCoverageAt(skeletal, clips, 2, 0.5).holdLastSec).toBe(1.3);
  });

  it('起始时间超出 clip → hold 不超过实际录像长度', () => {
    expect(clipCoverageAt(skeletal, clips, 2, 5).holdLastSec).toBe(2);
  });
});

describe('momentTimes 起始时间偏移', () => {
  it('从 startSec 开始按 fps 采样', () => {
    expect(momentTimes(3, 10, 2)).toEqual([2, 2.1, 2.2]);
    expect(momentTimes(3, 10)).toEqual([0, 0.1, 0.2]);
  });
});
