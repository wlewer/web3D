/**
 * Hi-Z 纯数学层单测（判定必须"保守"：宁可多渲，不可错剔）
 */
import { describe, expect, it } from 'vitest';
import { buildDepthImage, buildMaxMip, depthToViewZ, isFullyOccludedByDepth, mipLevelForRect, rectMaxDepth } from '../hiZ';

describe('hiZ · 深度线性化', () => {
  it('depth=0（天空）⇒ Infinity；depth=1 ⇒ far', () => {
    expect(depthToViewZ(0, 0.1, 100)).toBe(Infinity);
    expect(depthToViewZ(1, 0.1, 100)).toBe(100);
  });

  it('单调：depth 越大视距越远', () => {
    const a = depthToViewZ(0.2, 0.1, 100);
    const b = depthToViewZ(0.6, 0.1, 100);
    expect(a).toBeLessThan(b);
    expect(a).toBeGreaterThan(0);
  });

  it('已线性化的输入直接使用，非法值按最远处理', () => {
    const img = buildDepthImage(new Float32Array([1, 0, -3, 5]), 2, 2, 0.1, 100, true);
    expect(img.viewZ[0]).toBe(1);
    expect(img.viewZ[1]).toBe(Infinity);
    expect(img.viewZ[2]).toBe(Infinity);
    expect(img.viewZ[3]).toBe(5);
  });
});

describe('hiZ · max-mip', () => {
  const img = { w: 4, h: 2, viewZ: new Float32Array([1, 2, 3, 4, 5, 6, 7, 8]) };

  it('逐级取 max（不是 min）——判定要用"矩形内最远"', () => {
    const mip = buildMaxMip(img);
    expect(mip.levels[0].data[0]).toBe(1);
    // 4×2 → 2×1：max(1,2,5,6)=6, max(3,4,7,8)=8
    expect(Array.from(mip.levels[1].data)).toEqual([6, 8]);
  });

  it('矩形选级：块越小用越细的 mip', () => {
    expect(mipLevelForRect(1, 1)).toBe(0);
    expect(mipLevelForRect(8, 8)).toBe(3);
    expect(mipLevelForRect(0.5, 0.5)).toBe(0);
  });

  it('rectMaxDepth：覆盖整图 ⇒ 取全局最远', () => {
    const mip = buildMaxMip(img);
    expect(rectMaxDepth(mip, { x0: 0, y0: 0, x1: 1, y1: 1 })).toBe(8);
  });

  it('rectMaxDepth：矩形为空/越界 ⇒ Infinity（不判遮挡）', () => {
    const mip = buildMaxMip(img);
    expect(rectMaxDepth(mip, { x0: 0.6, y0: 0.6, x1: 0.6, y1: 0.6 })).toBe(Infinity);
    expect(rectMaxDepth(mip, { x0: 0.4, y0: 0.2, x1: 0.6, y1: 0.8 }, 0.5)).toBe(Infinity);
  });
});

describe('hiZ · 保守遮挡判据', () => {
  it('矩形内最远深度明显更近 ⇒ 判遮挡', () => {
    expect(isFullyOccludedByDepth(4, 10, 0.5)).toBe(true);
  });

  it('矩形里有"空的"像素（Infinity）⇒ 绝不判遮挡', () => {
    expect(isFullyOccludedByDepth(Infinity, 10, 0.5)).toBe(false);
  });

  it('贴得很近（差值小于 margin）⇒ 不判遮挡（防边缘漏剔）', () => {
    expect(isFullyOccludedByDepth(9.9, 10, 0.5)).toBe(false);
  });

  it('目标更近 ⇒ 不判遮挡（只有"更近的几何"才能挡）', () => {
    expect(isFullyOccludedByDepth(12, 10, 0.5)).toBe(false);
  });
});
