// SSAA 2× 降采样：sRGB 解码 → 线性光平均 → sRGB 编码；透明图用预乘 alpha 避免暗边。
// 纯函数，无 DOM/three 依赖，便于单测。

const SRGB_TO_LINEAR = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  SRGB_TO_LINEAR[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

export function linearToSrgb255(v: number): number {
  if (!(v > 0)) return 0;
  if (v >= 1) return 255;
  const c = v <= 0.0031308 ? v * 12.92 : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
  return Math.round(c * 255);
}

export interface DownsampleOptions {
  /** WebGL 读回是自下而上；默认 true 翻转成自上而下 */
  flipY?: boolean;
  /** 透明图：先乘 alpha 平均再反乘，避免透明黑边 */
  premultiply?: boolean;
}

/**
 * 2×2 盒式降采样（源必须是目标的 2× 尺寸）。
 * ★ 在线性光下平均：直接平均 sRGB 字节会让高对比边缘变暗（例：黑白各半应为 188，而非 128）。
 */
export function downsampleSrgb2x(
  src: Uint8Array,
  srcW: number,
  srcH: number,
  dst: Uint8Array | Uint8ClampedArray,
  dstW: number,
  dstH: number,
  opts: DownsampleOptions = {},
): void {
  const flipY = opts.flipY !== false;
  const premul = !!opts.premultiply;
  for (let y = 0; y < dstH; y++) {
    const sy0 = flipY ? srcH - 1 - 2 * y : 2 * y;
    const sy1 = flipY ? sy0 - 1 : sy0 + 1;
    const row0 = sy0 * srcW * 4;
    const row1 = sy1 * srcW * 4;
    for (let x = 0; x < dstW; x++) {
      const sx = 2 * x * 4;
      const idx = [row0 + sx, row0 + sx + 4, row1 + sx, row1 + sx + 4];
      let r = 0, g = 0, b = 0, a = 0;
      for (const i of idx) {
        const alpha = src[i + 3] / 255;
        const w = premul ? alpha : 1;
        r += SRGB_TO_LINEAR[src[i]] * w;
        g += SRGB_TO_LINEAR[src[i + 1]] * w;
        b += SRGB_TO_LINEAR[src[i + 2]] * w;
        a += alpha;
      }
      const al = a / 4;
      let rl = r / 4, gl = g / 4, bl = b / 4;
      if (premul && al > 0) { rl /= al; gl /= al; bl /= al; }
      const o = (y * dstW + x) * 4;
      dst[o] = linearToSrgb255(rl);
      dst[o + 1] = linearToSrgb255(gl);
      dst[o + 2] = linearToSrgb255(bl);
      dst[o + 3] = Math.round(al * 255);
    }
  }
}
