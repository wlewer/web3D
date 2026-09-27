/**
 * 微尘颗粒观感指标（纯函数，无浏览器依赖）—— 单一真源，禁止在验证脚本里另写一份。
 *
 * 设计要点（都是实测踩出来的，改前先读）：
 * 1. **阈值必须自适应**：画布背景不是纯黑（暗灰渐变/场景地面），固定 `lum>12` 会把整幅
 *    背景判成「微尘」（实测 cov=100%/uniCV=0，指标全废）。改为「直方图众数 = 背景基线」。
 * 2. **均匀度只统计有微尘的格**：包围盒里必然混入模型四周的背景空格（非凸轮廓），
 *    算进来会让 uniCV 随取景远近乱跳，测的其实是「形状占不占满包围盒」。
 * 3. **空洞只认「被微尘包围却空着」的格**：排除轮廓外的背景，只抓真正的成团/扫掠残迹。
 * 4. **颗粒纹理度 grain**：微尘 = 亮点 + 暗隙交替 → 相邻像素亮度差大；
 *    糊成连续亮面（点径过大/密度过饱和）→ 邻域平滑 → grain 掉到 0.1 以下。
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { PNG } = require('pngjs');

const meanOf = (sum, n) => (n > 0 ? sum / n : 0);

export function analyze(file) {
  const png = PNG.sync.read(readFileSync(file));
  const { width, height, data } = png;
  const lum = new Uint8Array(width * height);
  const sat = new Int32Array(width * height);
  const hist = new Int32Array(256);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const r = data[i]; const g = data[i + 1]; const b = data[i + 2];
      const l = (r * 0.299 + g * 0.587 + b * 0.114) | 0;
      const idx = y * width + x;
      lum[idx] = l;
      sat[idx] = Math.max(r, g, b) - Math.min(r, g, b);
      hist[l] += 1;
    }
  }
  let bg = 0;
  for (let l = 1; l < 256; l += 1) if (hist[l] > hist[bg]) bg = l;
  const TH = Math.max(32, Math.min(160, bg + 28));
  // ★ 屏蔽画布底缘的整行白带（2026-09-27）：demo 的加载进度 UI 叠在画布底部，
  //   element 截屏会把它一起拍进来（西红柿 L2 实测：底部 56px 整行纯白 4 万像素，
  //   把 均亮/grain 全部带偏到 247/0.02）。判定：自底向上连续的「整行 ≥90% 近白」
  //   行一律视为 UI 遮带，从统计中剔除（左右/顶缘同法，保险对称）。
  const isWhiteRow = (y) => {
    let white = 0;
    for (let x = 0; x < width; x += 1) if (lum[y * width + x] > 235) white += 1;
    return white >= width * 0.9;
  };
  const isWhiteCol = (x, y0, y1) => {
    let white = 0;
    for (let y = y0; y <= y1; y += 1) if (lum[y * width + x] > 235) white += 1;
    return white >= (y1 - y0 + 1) * 0.9;
  };
  let cropB = height - 1;
  while (cropB > 0 && isWhiteRow(cropB)) cropB -= 1;
  let cropT = 0;
  while (cropT < cropB && isWhiteRow(cropT)) cropT += 1;
  let cropR = width - 1;
  while (cropR > 0 && isWhiteCol(cropR, cropT, cropB)) cropR -= 1;
  let cropL = 0;
  while (cropL < cropR && isWhiteCol(cropL, cropT, cropB)) cropL += 1;
  let minX = width; let minY = height; let maxX = -1; let maxY = -1;
  for (let y = cropT; y <= cropB; y += 1) {
    for (let x = cropL; x <= cropR; x += 1) {
      if (lum[y * width + x] > TH) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const base = { width, height, bg, th: TH };
  if (maxX < 0) {
    return { ...base, grain: 0, coloredPct: 0, cov: 0, innerCov: 0, uniCV: 1, holes: 0, sat: 0, meanLum: 0, bbox: null };
  }
  const bw = maxX - minX + 1;
  const bh = maxY - minY + 1;
  const GX = 12; const GY = 12;
  const cw = bw / GX; const ch = bh / GY;
  const cellCov = new Float64Array(GX * GY);
  const cellN = new Float64Array(GX * GY);
  let innerLit = 0; let lit = 0; let satSum = 0; let lumSum = 0; let colored = 0;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const idx = y * width + x;
      const l = lum[idx];
      const c = ((y - minY) / ch | 0) * GX + ((x - minX) / cw | 0);
      cellN[c] += 1;
      if (l > TH) {
        innerLit += 1; lit += 1;
        satSum += sat[idx]; lumSum += l;
        cellCov[c] += 1;
        if (sat[idx] > 40) colored += 1;
      }
    }
  }
  const covs = [];
  for (let c = 0; c < cellCov.length; c += 1) covs.push(cellN[c] > 0 ? cellCov[c] / cellN[c] : 0);
  const litCells = covs.filter((v) => v > 0.05);
  const meanLit = litCells.reduce((s, v) => s + v, 0) / Math.max(1, litCells.length);
  const sdLit = Math.sqrt(litCells.reduce((s, v) => s + (v - meanLit) ** 2, 0) / Math.max(1, litCells.length));
  let holeCells = 0;
  for (let gy = 0; gy < GY; gy += 1) {
    for (let gx = 0; gx < GX; gx += 1) {
      const c = gy * GX + gx;
      if (covs[c] > 0.02) continue;
      const nb = [gx > 0 ? c - 1 : -1, gx < GX - 1 ? c + 1 : -1, gy > 0 ? c - GX : -1, gy < GY - 1 ? c + GX : -1];
      if (nb.some((q) => q >= 0 && covs[q] > 0.4)) holeCells += 1;
    }
  }
  // 颗粒纹理度：模型区域内相邻像素亮度差的均值，归一到 0~1（对整体明暗不敏感）
  let dsum = 0; let dn = 0;
  for (let y = minY; y <= maxY; y += 1) {
    for (let x = minX; x <= maxX; x += 1) {
      const idx = y * width + x;
      const litHere = lum[idx] > TH;
      const litRight = x + 1 <= maxX && lum[idx + 1] > TH;
      const litDown = y + 1 <= maxY && lum[idx + width] > TH;
      if (!litHere && !litRight && !litDown) continue;
      if (x + 1 <= maxX) { dsum += Math.abs(lum[idx + 1] - lum[idx]); dn += 1; }
      if (y + 1 <= maxY) { dsum += Math.abs(lum[idx + width] - lum[idx]); dn += 1; }
    }
  }
  const mad = dn ? dsum / dn : 0;
  const meanLum = meanOf(lumSum, innerLit);
  return {
    ...base,
    grain: +(2 * mad / (2 * mad + Math.max(1, meanLum))).toFixed(3),
    coloredPct: +(innerLit ? (colored / innerLit) * 100 : 0).toFixed(1),
    cov: +(lit / Math.max(1, (cropR - cropL + 1) * (cropB - cropT + 1)) * 100).toFixed(1),
    innerCov: +(innerLit / (bw * bh) * 100).toFixed(1),
    uniCV: +(meanLit > 0 ? sdLit / meanLit : 1).toFixed(3),
    holes: holeCells,
    sat: +meanOf(satSum, innerLit).toFixed(1),
    meanLum: +meanLum.toFixed(1),
    bbox: [minX, minY, maxX, maxY],
  };
}

export const METRIC_HEADER = '  cov%  innerCov%  uniCV  holes    sat  grain  彩%   均亮';
export const formatMetrics = (v) =>
  `${String(v.cov).padStart(5)} ${String(v.innerCov).padStart(10)} ${String(v.uniCV).padStart(6)} ${String(v.holes).padStart(6)} ${String(v.sat).padStart(6)} ${String(v.grain).padStart(6)} ${String(v.coloredPct).padStart(5)} ${String(v.meanLum).padStart(6)}`;
