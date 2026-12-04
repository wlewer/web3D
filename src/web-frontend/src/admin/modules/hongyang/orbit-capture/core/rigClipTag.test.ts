import { describe, expect, it } from 'vitest';
import { rigClipTag, type RigDatasetOptions } from './zip';

function opts(over: Partial<RigDatasetOptions> = {}): RigDatasetOptions {
  return {
    modelUrl: 'robot.glb',
    fovDeg: 50,
    fps: 10,
    rig: { startSec: 0 },
    motion: { source: 'skeletal', clipIndex: 0, spinTurnsPerSec: 0.25, bobAmpRatio: 0, bobHz: 0.5 },
    clips: [{ name: 'Dance', durationSec: 2 } as never],
    moments: 20,
    times: [],
    ...over,
  } as unknown as RigDatasetOptions;
}

describe('rigClipTag — 一个动作一个包的文件名标识', () => {
  it('单段动作：标签只含动作名', () => {
    expect(rigClipTag(opts())).toBe('Dance');
  });

  it('长动作分段：标签带 SxxofN，便于区分第几段', () => {
    const tag = rigClipTag(opts({ clips: [{ name: 'Walk', durationSec: 6 } as never] }));
    expect(tag).toMatch(/^Walk-S\d{2}of\d+$/);
  });

  it('无 clip 的兜底来源可辨', () => {
    expect(rigClipTag(opts({ clips: [], motion: { source: 'procedural', clipIndex: 0, spinTurnsPerSec: 0.25, bobAmpRatio: 0, bobHz: 0.5 } }))).toBe('procedural');
    expect(rigClipTag(opts({ clips: [], motion: { source: 'static', clipIndex: 0, spinTurnsPerSec: 0, bobAmpRatio: 0, bobHz: 0.5 } }))).toBe('static');
  });

  it('文件名不合法字符会被替换', () => {
    expect(rigClipTag(opts({ clips: [{ name: 'a/b c', durationSec: 2 } as never] }))).toBe('a_b_c');
  });
});
