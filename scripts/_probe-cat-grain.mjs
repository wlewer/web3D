#!/usr/bin/env node
/**
 * 量化参考抽帧（猫颗粒）的观感曲线：
 *   亮度 / 饱和度 / 非黑覆盖率(前景) / 边缘密度(颗粒感)
 * 用法：node scripts/_probe-cat-grain.mjs [--dir=...]
 */
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const arg = (n, d) => {
  const a = process.argv.find((x) => x.startsWith(`--${n}=`));
  return a ? a.slice(n.length + 3) : d;
};
const DIR = arg('dir', 'D:/BaiduNetdiskDownload/video/猫颗粒-抽帧/raw_frames');
const files = fs.readdirSync(DIR).filter((f) => /\.(jpg|png)$/i.test(f)).sort();

const LAP = [[0, 1, 0], [1, -4, 1], [0, 1, 0]];
const rows = [];
for (const f of files) {
  const buf = await sharp(path.join(DIR, f)).removeAlpha().toBuffer();
  const meta = await sharp(buf).metadata();
  // 裁掉右侧 UI（约 8%）
  const w = Math.floor(meta.width * 0.9);
  const img = sharp(buf).extract({ left: 0, top: 0, width: w, height: meta.height });
  const raw = await img.raw().toBuffer({ resolveWithObject: true });
  const { data, info } = raw;
  let sum = 0, n = 0, fg = 0, satSum = 0;
  for (let i = 0; i < data.length; i += 3) {
    const r = data[i], g = data[i + 1], b = data[i + 2];
    const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sum += l; n++;
    if (l > 24) fg++;
    const mx = Math.max(r, g, b), mn = Math.min(r, g, b);
    satSum += mx === 0 ? 0 : (mx - mn) / mx;
  }
  const edges = await sharp(buf).extract({ left: 0, top: 0, width: w, height: meta.height })
    .greyscale().convolve({ width: 3, height: 3, kernel: LAP.flat(), scale: 1, offset: 0 }).stats();
  rows.push({
    frame: f.replace(/\D+/g, ''),
    mean: +(sum / n).toFixed(1),
    fg: +(fg / n).toFixed(3),
    sat: +(satSum / n).toFixed(3),
    grain: +edges.channels[0].stdev.toFixed(1),
  });
}
console.log('frame | meanLuma | 前景覆盖 | 饱和度 | 边缘密度');
for (const r of rows) console.log(`${r.frame} | ${r.mean} | ${r.fg} | ${r.sat} | ${r.grain}`);
const first = rows[0], mid = rows[Math.floor(rows.length / 2)], last = rows[rows.length - 1];
console.log('\n趋势：');
console.log('  亮度', first.mean, '→', mid.mean, '→', last.mean);
console.log('  前景', first.fg, '→', mid.fg, '→', last.fg);
console.log('  饱和', first.sat, '→', mid.sat, '→', last.sat);
console.log('  颗粒', first.grain, '→', mid.grain, '→', last.grain);
