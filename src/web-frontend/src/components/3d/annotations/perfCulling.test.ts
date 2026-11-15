/**
 * perfCulling 单元测试（Phase 5 · 性能裁剪纯函数）
 */
import { describe, it, expect } from 'vitest';
import { isScreenInViewport, shouldProjectOnFrame, CULL_MARGIN_DEFAULT } from './perfCulling';

describe('perfCulling', () => {
  it('isScreenInViewport：视口内 / 边距内 / 越界判定', () => {
    expect(isScreenInViewport(100, 100, 1920, 1080)).toBe(true);
    expect(isScreenInViewport(-100, 100, 1920, 1080)).toBe(true); // 边距内
    expect(isScreenInViewport(-300, 100, 1920, 1080)).toBe(false); // 超出左边距
    expect(isScreenInViewport(2000, 100, 1920, 1080)).toBe(true); // 右边距内（2120）
    expect(isScreenInViewport(2200, 100, 1920, 1080)).toBe(false); // 超出右边距
    expect(isScreenInViewport(100, 5000, 1920, 1080)).toBe(false);
    expect(isScreenInViewport(0, 0, 0, 0)).toBe(false); // 空容器
    expect(CULL_MARGIN_DEFAULT).toBe(200);
  });

  it('shouldProjectOnFrame：slice<=1 每帧投影；slice=2 round-robin 摊开', () => {
    expect(shouldProjectOnFrame(0, 0, 1)).toBe(true);
    // slice=2：index+frame 偶数才投影 → 相邻 index 交错
    expect(shouldProjectOnFrame(0, 0, 2)).toBe(true);
    expect(shouldProjectOnFrame(0, 1, 2)).toBe(false);
    expect(shouldProjectOnFrame(1, 0, 2)).toBe(false);
    expect(shouldProjectOnFrame(1, 1, 2)).toBe(true);
    // slice=3
    expect(shouldProjectOnFrame(0, 0, 3)).toBe(true);
    expect(shouldProjectOnFrame(0, 1, 3)).toBe(false);
    expect(shouldProjectOnFrame(2, 1, 3)).toBe(true);
  });
});
