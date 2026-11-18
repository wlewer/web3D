import { describe, it, expect } from 'vitest';
import { downsampleSrgb2x, linearToSrgb255 } from './supersample';

const px = (r: number, g: number, b: number, a = 255) => [r, g, b, a];

describe('supersample 2× 线性光降采样', () => {
  it('黑白各半在线性光平均 → 188，而不是 sRGB 直接平均的 128', () => {
    const src = new Uint8Array([
      ...px(0, 0, 0), ...px(255, 255, 255),
      ...px(0, 0, 0), ...px(255, 255, 255),
    ]);
    const dst = new Uint8Array(4);
    downsampleSrgb2x(src, 2, 2, dst, 1, 1, { flipY: false });
    expect(dst[0]).toBeGreaterThan(180);
    expect(dst[0]).toBeLessThan(195);
    expect(linearToSrgb255(0.5)).toBe(dst[0]);
  });

  it('透明图预乘 alpha：红色 + 透明 → 红 255 / alpha 128（无暗边）', () => {
    const src = new Uint8Array([
      ...px(255, 0, 0, 255), ...px(0, 0, 0, 0),
      ...px(255, 0, 0, 255), ...px(0, 0, 0, 0),
    ]);
    const dst = new Uint8Array(4);
    downsampleSrgb2x(src, 2, 2, dst, 1, 1, { flipY: false, premultiply: true });
    expect(dst[0]).toBeGreaterThan(250);
    expect(dst[1]).toBeLessThan(5);
    expect(dst[2]).toBeLessThan(5);
    expect(dst[3]).toBeGreaterThanOrEqual(127);
    expect(dst[3]).toBeLessThanOrEqual(129);
  });

  it('不预乘时同类样本会变暗（对照实验，锁住正确性）', () => {
    const src = new Uint8Array([
      ...px(255, 0, 0, 255), ...px(0, 0, 0, 0),
      ...px(255, 0, 0, 255), ...px(0, 0, 0, 0),
    ]);
    const dst = new Uint8Array(4);
    downsampleSrgb2x(src, 2, 2, dst, 1, 1, { flipY: false, premultiply: false });
    expect(dst[0]).toBeLessThan(200);
  });

  it('flipY：WebGL 底行在上 → 输出顶行取源底行', () => {
    const blue = px(0, 0, 255);
    const red = px(255, 0, 0);
    const src = new Uint8Array([
      ...blue, ...blue,   // 源第 0 行（WebGL 底部）
      ...blue, ...blue,
      ...red, ...red,
      ...red, ...red,     // 源最后一行（WebGL 顶部）
    ]);
    const dst = new Uint8Array(8);
    downsampleSrgb2x(src, 2, 4, dst, 1, 2, { flipY: true });
    expect(dst[0]).toBeGreaterThan(250); // 输出顶行 = 红
    expect(dst[2]).toBeLessThan(5);
    expect(dst[4]).toBeLessThan(5);      // 输出底行 = 蓝
    expect(dst[6]).toBeGreaterThan(250);
  });
});
