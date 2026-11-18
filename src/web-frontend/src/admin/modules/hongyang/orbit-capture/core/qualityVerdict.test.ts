import { describe, it, expect } from 'vitest';
import { frameVerdict, type FrameQuality } from './quality';

const frame = (over: Partial<FrameQuality>): FrameQuality => ({
  cover: 0.4,
  edgeTouch: 0,
  brightness: 0.3,
  blurVar: 100,
  sharpVar: 200,
  bboxW: 100,
  bboxH: 100,
  heightFill: 0.5,
  ...over,
});

describe('frameVerdict：灾难性模糊门（实测分界 5）', () => {
  it('Penguin 平滑清晰帧 blurVar=14.3 合格', () => {
    const v = frameVerdict(frame({ blurVar: 14.3, sharpVar: 4.9 }));
    expect(v.reasons).not.toContain('blur');
    expect(v.ok).toBe(true);
  });
  it('XBot 清晰帧 blurVar=23.8（旧 30 会误杀）合格', () => {
    const v = frameVerdict(frame({ blurVar: 23.8, sharpVar: 7.7 }));
    expect(v.reasons).not.toContain('blur');
  });
  it('Penguin 2px 模糊 blurVar=1.6 → blur', () => {
    expect(frameVerdict(frame({ blurVar: 1.6, sharpVar: 0.3 })).reasons).toContain('blur');
  });
  it('XBot 2px 模糊 blurVar=2.4 → blur', () => {
    expect(frameVerdict(frame({ blurVar: 2.4, sharpVar: 0.4 })).reasons).toContain('blur');
  });
  it('4px 模糊 blurVar=0.6 → blur', () => {
    expect(frameVerdict(frame({ blurVar: 0.6, sharpVar: 0.2 })).reasons).toContain('blur');
  });
  it('覆盖/触边判定不受 sharpVar 影响', () => {
    expect(frameVerdict(frame({ cover: 0.02, sharpVar: 500 })).reasons).toContain('cover-small');
  });
});
