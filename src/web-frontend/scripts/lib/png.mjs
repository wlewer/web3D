/**
 * 极简 PNG 解码 + 画面统计（无第三方依赖）
 * ---------------------------------------------------------------------------
 * 为什么需要：PlayCanvas/WebGPU 的 canvas 用 ctx.drawImage 回读会得到空白，
 * 必须走真实截图（PNG）再在 Node 侧解码统计。
 *
 * 支持：8bit、非隔行、颜色类型 2(RGB)/6(RGBA)/0(灰度)——Playwright 截图均为 6(RGBA) 或 2(RGB)。
 */
import { inflateSync } from 'node:zlib';

/** 解码 PNG buffer → { width, height, rgba: Uint8Array } */
export function decodePng(buf) {
  if (buf.readUInt32BE(0) !== 0x89504e47) throw new Error('不是 PNG');
  let pos = 8;
  let width = 0, height = 0, bitDepth = 0, colorType = 0, interlace = 0;
  const idat = [];
  while (pos < buf.length) {
    const len = buf.readUInt32BE(pos); pos += 4;
    const type = buf.toString('ascii', pos, pos + 4); pos += 4;
    const data = buf.subarray(pos, pos + len); pos += len + 4; // 跳过 CRC
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); height = data.readUInt32BE(4);
      bitDepth = data[8]; colorType = data[9]; interlace = data[12];
    } else if (type === 'IDAT') idat.push(data);
    else if (type === 'IEND') break;
  }
  if (bitDepth !== 8) throw new Error(`仅支持 8bit（实际 ${bitDepth}）`);
  if (interlace !== 0) throw new Error('不支持隔行 PNG');
  const channels = colorType === 6 ? 4 : colorType === 2 ? 3 : colorType === 0 ? 1 : 0;
  if (!channels) throw new Error(`不支持的颜色类型 ${colorType}`);

  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  const out = new Uint8Array(width * height * 4);
  const prev = new Uint8Array(stride);
  let cur = new Uint8Array(stride);
  let p = 0;
  for (let y = 0; y < height; y += 1) {
    const filter = raw[p]; p += 1;
    cur.set(raw.subarray(p, p + stride)); p += stride;
    for (let x = 0; x < stride; x += 1) {
      const a = x >= channels ? cur[x - channels] : 0;
      const b = prev[x];
      const c = x >= channels ? prev[x - channels] : 0;
      switch (filter) {
        case 1: cur[x] = (cur[x] + a) & 0xff; break;
        case 2: cur[x] = (cur[x] + b) & 0xff; break;
        case 3: cur[x] = (cur[x] + ((a + b) >> 1)) & 0xff; break;
        case 4: {
          const pp = a + b - c;
          const pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
          const pr = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
          cur[x] = (cur[x] + pr) & 0xff;
          break;
        }
        default: break;
      }
    }
    for (let x = 0; x < width; x += 1) {
      const o = (y * width + x) * 4;
      if (channels >= 3) {
        out[o] = cur[x * channels];
        out[o + 1] = cur[x * channels + 1];
        out[o + 2] = cur[x * channels + 2];
        out[o + 3] = channels === 4 ? cur[x * channels + 3] : 255;
      } else {
        out[o] = out[o + 1] = out[o + 2] = cur[x];
        out[o + 3] = 255;
      }
    }
    prev.set(cur);
  }
  return { width, height, rgba: out };
}

/**
 * 画面统计：亮度 / 覆盖率(非背景) / 平均梯度 / RGB 均值
 * @param {{width:number,height:number,rgba:Uint8Array}} img
 * @param {number} bgThresh 低于该亮度视为背景
 */
export function imageStats(img, bgThresh = 0.06) {
  const { width: W, height: H, rgba: d } = img;
  let sum = 0, grad = 0, non = 0, sr = 0, sg = 0, sb = 0;
  const n = W * H;
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const o = (y * W + x) * 4;
      const r = d[o] / 255, g = d[o + 1] / 255, b = d[o + 2] / 255;
      const v = 0.299 * r + 0.587 * g + 0.114 * b;
      sum += v; sr += r; sg += g; sb += b;
      if (v > bgThresh) non += 1;
      if (x + 1 < W) {
        const o2 = o + 4;
        const v2 = (d[o2] * 0.299 + d[o2 + 1] * 0.587 + d[o2 + 2] * 0.114) / 255;
        grad += Math.abs(v - v2);
      }
    }
  }
  return {
    width: W,
    height: H,
    luma: +(sum / n).toFixed(4),
    coverage: +(non / n).toFixed(4),
    grad: +(grad / n).toFixed(5),
    rgb: [+(sr / n).toFixed(3), +(sg / n).toFixed(3), +(sb / n).toFixed(3)],
  };
}
