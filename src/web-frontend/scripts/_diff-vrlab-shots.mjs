#!/usr/bin/node
/**
 * 临时取证：三张同机位截图的数值差异分析（本机无图像查看能力，用数据代替眼睛）
 * 输出：整体均值/最大值/亮度均值 + 96×60 ASCII 差异热力图（判"全局色差"还是"局部空洞"）
 * 用法：node scripts/_diff-vrlab-shots.mjs
 */
import sharp from 'sharp';
import { resolve } from 'node:path';

const OUT = resolve('test-artifacts');
const files = {
  base: resolve(OUT, 'vrlab-shot-base.png'),
  q1: resolve(OUT, 'vrlab-shot-q1.png'),
  q2: resolve(OUT, 'vrlab-shot-q2.png'),
};
const W = 96;
const H = 60;

async function gray(path) {
  const buf = await sharp(path).resize(W, H, { fit: 'fill' }).greyscale().raw().toBuffer();
  return new Uint8Array(buf);
}

const [a, b, c] = await Promise.all([gray(files.base), gray(files.q1), gray(files.q2)]);

function stats(x, y, label) {
  let sum = 0;
  let max = 0;
  let n = 0;
  let big = 0;
  const map = [];
  for (let i = 0; i < x.length; i += 1) {
    const d = Math.abs(x[i] - y[i]);
    sum += d;
    max = Math.max(max, d);
    if (d > 16) big += 1;
    n += 1;
    map.push(d);
  }
  const meanA = [...x].reduce((s, v) => s + v, 0) / x.length;
  const meanB = [...y].reduce((s, v) => s + v, 0) / y.length;
  console.log(`\n[${label}] 均值差=${(sum / n).toFixed(2)} 最大=${max} 差>16 像素占比=${((big / n) * 100).toFixed(1)}% | 亮度均 ${meanA.toFixed(1)} vs ${meanB.toFixed(1)}`);
  return map;
}

const chars = ' .:-=+*#%@';
function heat(map) {
  let out = '';
  for (let y = 0; y < H; y += 1) {
    let line = '';
    for (let x = 0; x < W; x += 1) {
      const d = map[y * W + x];
      const k = Math.min(chars.length - 1, Math.floor((d / 32) * (chars.length - 1)));
      line += chars[k];
    }
    out += line + '\n';
  }
  return out;
}

stats(a, b, 'base vs Q1(无LoD)');
const m2 = stats(a, c, 'base vs Q2(含LoD, 80k)');
console.log('\n=== base vs Q2 差异热力图（空格=一致，@=差≥32）===');
console.log(heat(m2));
