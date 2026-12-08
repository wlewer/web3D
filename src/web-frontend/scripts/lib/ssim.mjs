/**
 * 图像质量工具（SSIM / PSNR）—— 2026-11-28 M1
 * ---------------------------------------------------------------------------
 * 为什么单独成库：此前各探针各自复制一份 ssim 实现（_probe-decimate / _probe-vrlab-curve 等），
 * 口径不一致且无法进 CI。这里统一成：灰度化 → 分块 SSIM（默认 8×8）→ 返回整体/分带。
 *
 * 注意口径：SSIM 对"相机是否同一机位"极其敏感（相位不同会虚假偏低），
 * 所以调用方必须固定机位（vr-lab 用 ?orbit=0 + 不传 pose 走确定性默认取景）。
 */
export function toGray(img) {
  const { width: W, height: H, rgba } = img;
  const g = new Float32Array(W * H);
  for (let i = 0, p = 0; i < rgba.length; i += 4, p += 1) {
    g[p] = (rgba[i] * 0.299 + rgba[i + 1] * 0.587 + rgba[i + 2] * 0.114) / 255;
  }
  return { g, W, H };
}

/** 裁剪矩形区域成独立灰度图 */
export function crop(gray, x0, y0, x1, y1) {
  const { g, W } = gray;
  const w = Math.max(1, x1 - x0), h = Math.max(1, y1 - y0);
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + x] = g[(y + y0) * W + (x + x0)];
  return { g: out, W: w, H: h };
}

/** 分块 SSIM（box 窗口，默认 8） */
export function ssim(a, b, box = 8) {
  const { g: ga, W, H } = a;
  const { g: gb } = b;
  const C1 = 0.01 ** 2, C2 = 0.03 ** 2;
  let sum = 0, n = 0;
  for (let y = 0; y + box <= H; y += box) {
    for (let x = 0; x + box <= W; x += box) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0, cnt = 0;
      for (let dy = 0; dy < box; dy++) {
        for (let dx = 0; dx < box; dx++) {
          const i = (y + dy) * W + (x + dx);
          const va = ga[i], vb = gb[i];
          sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb; cnt += 1;
        }
      }
      const ma = sa / cnt, mb = sb / cnt;
      const va = saa / cnt - ma * ma, vb = sbb / cnt - mb * mb, cov = sab / cnt - ma * mb;
      sum += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      n += 1;
    }
  }
  return n ? sum / n : 1;
}

/** PSNR（0–255 口径） */
export function psnr(a, b) {
  const { g: ga, W, H } = a;
  const { g: gb } = b;
  let se = 0, n = 0;
  for (let i = 0; i < ga.length; i++) { const d = (ga[i] - gb[i]) * 255; se += d * d; n += 1; }
  const mse = se / Math.max(1, n);
  return mse < 1e-12 ? 99 : 10 * Math.log10((255 * 255) / mse);
}
