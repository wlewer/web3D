import { describe, it, expect } from 'vitest';
import { sanitizeLocks } from './locks';

describe('sanitizeLocks 锁定集合容错', () => {
  it('合法数据去重保序', () => {
    const l = sanitizeLocks({ v: 1, traj: ['samplesPerRing', 'mode', 'samplesPerRing'], rig: ['cameraCount'], options: ['format'] });
    expect(l.traj).toEqual(['samplesPerRing', 'mode']);
    expect(l.rig).toEqual(['cameraCount']);
    expect(l.options).toEqual(['format']);
  });
  it('非字符串/空串过滤', () => {
    const l = sanitizeLocks({ v: 1, traj: ['a', 1, '', null, 'b'], rig: 'bad', options: {} });
    expect(l).toEqual({ v: 1, traj: ['a', 'b'], rig: [], options: [] });
  });
  it('版本不符/损坏降级为空', () => {
    expect(sanitizeLocks({ v: 2, traj: ['a'] })).toEqual({ v: 1, traj: [], rig: [], options: [] });
    expect(sanitizeLocks(null)).toEqual({ v: 1, traj: [], rig: [], options: [] });
    expect(sanitizeLocks('x')).toEqual({ v: 1, traj: [], rig: [], options: [] });
  });
});
