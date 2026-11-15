/**
 * VRLab · SSIM 纯函数单测
 * ---------------------------------------------------------------------------
 * A/B 同屏、门禁脚本、导出报告都用这一套度量。它一旦算错，
 * "左屏 0.99、脚本 0.63"这种自相矛盾就会出现 —— 必须用已知答案锁死。
 */
import { describe, expect, it } from 'vitest';
import { madGray, rgbaToGray, ssimGray } from '../ssim';

/** 造一张 w×h 的 RGBA 纯色图 */
function solid(w: number, h: number, [r, g, b]: [number, number, number]): Uint8Array {
  const buf = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    buf[i * 4] = r;
    buf[i * 4 + 1] = g;
    buf[i * 4 + 2] = b;
    buf[i * 4 + 3] = 255;
  }
  return buf;
}

/** 造一张带棋盘格的图（用于"结构相同/不同"的判定） */
function checker(w: number, h: number, a = 0, b = 255): Uint8Array {
  const buf = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const v = (Math.floor(x / 4) + Math.floor(y / 4)) % 2 === 0 ? a : b;
      const i = (y * w + x) * 4;
      buf[i] = v; buf[i + 1] = v; buf[i + 2] = v; buf[i + 3] = 255;
    }
  }
  return buf;
}

describe('ssim · RGBA→灰度', () => {
  it('按 Rec.709 加权', () => {
    const { gray } = rgbaToGray(solid(2, 2, [255, 0, 0]), 2, 2, 1);
    expect(gray[0]).toBeCloseTo(0.2126 * 255, 3);
  });

  it('stride 抽样后尺寸按比例缩小', () => {
    const { w, h } = rgbaToGray(solid(16, 8, [10, 10, 10]), 16, 8, 4);
    expect(w).toBe(4);
    expect(h).toBe(2);
  });
});

describe('ssim · 相似度', () => {
  it('同一张图 ⇒ 1', () => {
    const a = rgbaToGray(checker(32, 32), 32, 32, 1);
    expect(ssimGray(a, a)).toBeCloseTo(1, 4);
  });

  it('反相棋盘 ⇒ 明显低（结构性差异被抓到）', () => {
    const a = rgbaToGray(checker(32, 32, 0, 255), 32, 32, 1);
    const b = rgbaToGray(checker(32, 32, 255, 0), 32, 32, 1);
    const s = ssimGray(a, b);
    expect(s).not.toBeNull();
    expect(s!).toBeLessThan(0.6);
  });

  it('纯色亮度差 10% ⇒ 高但非 1', () => {
    const a = rgbaToGray(solid(32, 32, [200, 200, 200]), 32, 32, 1);
    const b = rgbaToGray(solid(32, 32, [180, 180, 180]), 32, 32, 1);
    const s = ssimGray(a, b)!;
    expect(s).toBeGreaterThan(0.9);
    expect(s).toBeLessThan(1);
  });

  it('尺寸太小（不足一个窗口）⇒ null，而不是 0', () => {
    const a = rgbaToGray(solid(4, 4, [1, 1, 1]), 4, 4, 1);
    expect(ssimGray(a, a)).toBeNull();
  });
});

describe('ssim · MAD', () => {
  it('同一张图 ⇒ 0', () => {
    const a = rgbaToGray(checker(16, 16), 16, 16, 1);
    expect(madGray(a, a)).toBe(0);
  });

  it('全黑 vs 全白 ⇒ 255', () => {
    const a = rgbaToGray(solid(16, 16, [0, 0, 0]), 16, 16, 1);
    const b = rgbaToGray(solid(16, 16, [255, 255, 255]), 16, 16, 1);
    expect(madGray(a, b)).toBe(255);
  });
});
