import { describe, expect, it } from 'vitest';
import { resolveTrainIters } from './trainParams';

describe('resolveTrainIters', () => {
  it('24v 使用包内步数', () => {
    expect(resolveTrainIters({ cams: 24, metaIters: 1000, fallback: 1000 })).toBe(1000);
  });

  it('48v 旧包记录 1000 步时抬到交付档 1500', () => {
    expect(resolveTrainIters({ cams: 48, metaIters: 1000, hw48: 1500 })).toBe(1500);
  });

  it('48v 包内更高步数不被压低', () => {
    expect(resolveTrainIters({ cams: 48, metaIters: 2000, hw48: 1500 })).toBe(2000);
  });

  it('48v 无包内步数时用硬件 48v 档', () => {
    expect(resolveTrainIters({ cams: 48, hw48: 1500 })).toBe(1500);
  });

  it('无包内步数且非 48v 时用当前参数兜底', () => {
    expect(resolveTrainIters({ cams: 24, fallback: 1200 })).toBe(1200);
  });
});
