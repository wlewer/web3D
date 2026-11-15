/**
 * VRLab · SSIM（灰度、8×8 窗口）——纯函数，供"同屏 A/B"与脚本复用
 * ---------------------------------------------------------------------------
 * 为什么统一到这里：A/B 同屏对比、门禁脚本、导出报告都必须用**同一套**画质度量，
 * 否则"左屏 0.998、脚本 0.63"这种互相打脸的情况一定会出现。
 */

export type GrayBuf = Uint8ClampedArray | Uint8Array | Float32Array;

/**
 * RGBA → 灰度（Rec.709），按 `stride` 抽样（1 = 全采样）。
 * @returns { w, h, gray }（w/h 为抽样后的尺寸）
 */
export function rgbaToGray(
  rgba: Uint8Array | Uint8ClampedArray,
  width: number,
  height: number,
  stride = 1,
): { w: number; h: number; gray: Float32Array } {
  const s = Math.max(1, Math.floor(stride));
  const w = Math.floor(width / s);
  const h = Math.floor(height / s);
  const gray = new Float32Array(w * h);
  for (let y = 0; y < h; y += 1) {
    const sy = y * s;
    for (let x = 0; x < w; x += 1) {
      const i = (sy * width + x * s) * 4;
      gray[y * w + x] = 0.2126 * rgba[i] + 0.7152 * rgba[i + 1] + 0.0722 * rgba[i + 2];
    }
  }
  return { w, h, gray };
}

/**
 * 灰度 SSIM（8×8 窗口，带 C1/C2 稳定项）。
 * @returns 0–1；尺寸不足一个窗口时返回 null（调用方要知道"算不了"，而不是拿到 0）
 */
export function ssimGray(
  a: { w: number; h: number; gray: GrayBuf },
  b: { w: number; h: number; gray: GrayBuf },
  win = 8,
): number | null {
  const w = Math.min(a.w, b.w);
  const h = Math.min(a.h, b.h);
  if (w < win || h < win) return null;
  const L = 255;
  const C1 = (0.01 * L) ** 2;
  const C2 = (0.03 * L) ** 2;
  const ga = a.gray;
  const gb = b.gray;
  let acc = 0;
  let n = 0;
  for (let y = 0; y + win <= h; y += win) {
    for (let x = 0; x + win <= w; x += win) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      const cnt = win * win;
      for (let dy = 0; dy < win; dy += 1) {
        const row = (y + dy) * a.w;
        const rowB = (y + dy) * b.w;
        for (let dx = 0; dx < win; dx += 1) {
          const va = ga[row + x + dx];
          const vb = gb[rowB + x + dx];
          sa += va; sb += vb;
          saa += va * va; sbb += vb * vb; sab += va * vb;
        }
      }
      const ma = sa / cnt;
      const mb = sb / cnt;
      const vA = saa / cnt - ma * ma;
      const vB = sbb / cnt - mb * mb;
      const cov = sab / cnt - ma * mb;
      acc += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (vA + vB + C2));
      n += 1;
    }
  }
  return n ? Math.round((acc / n) * 1e4) / 1e4 : null;
}

/** 平均绝对差（0–255），比 SSIM 更直观地暴露"整屏偏色/变亮" */
export function madGray(a: { w: number; h: number; gray: GrayBuf }, b: { w: number; h: number; gray: GrayBuf }): number {
  const w = Math.min(a.w, b.w);
  const h = Math.min(a.h, b.h);
  if (!w || !h) return 0;
  let sum = 0;
  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      sum += Math.abs(a.gray[y * a.w + x] - b.gray[y * b.w + x]);
    }
  }
  return Math.round((sum / (w * h)) * 100) / 100;
}
