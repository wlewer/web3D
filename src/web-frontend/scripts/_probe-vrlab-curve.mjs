#!/usr/bin/node
/**
 * 临时取证：预算 → 画质/成本曲线（M6 校准用）
 * 对同一机位、同一资产，扫 budget = 100% / 72% / 48% / 24%，输出
 *   SSIM(vs 全量) / 平均绝对差 / activeSplats / sort 次数 / sort&read 耗时
 * 用途：①给 deviceBudget 预设定阈值 ②给 Q2 门禁定"多少预算允许掉多少画质"
 * 用法：node scripts/_probe-vrlab-curve.mjs [--model=...] [--secs=3]
 */
import { createRequire } from 'node:module';
import sharp from 'sharp';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
const MODEL = (process.argv.find((a) => a.startsWith('--model=')) || '--model=/models/butterfly-ai.spz').split('=')[1];
const SECS = Number((process.argv.find((a) => a.startsWith('--secs=')) || '--secs=3').split('=')[1]);
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const W = 64;
const H = 36;
async function gray(path) {
  const buf = await sharp(path).resize(W, H, { fit: 'fill' }).greyscale().raw().toBuffer();
  return new Uint8Array(buf);
}
function ssim(a, b) {
  const L = 255;
  const C1 = (0.01 * L) ** 2;
  const C2 = (0.03 * L) ** 2;
  const win = 8;
  let acc = 0;
  let n = 0;
  for (let y = 0; y + win <= H; y += win) {
    for (let x = 0; x + win <= W; x += win) {
      let sa = 0, sb = 0, saa = 0, sbb = 0, sab = 0;
      const cnt = win * win;
      for (let dy = 0; dy < win; dy += 1) {
        for (let dx = 0; dx < win; dx += 1) {
          const i = (y + dy) * W + (x + dx);
          const va = a[i];
          const vb = b[i];
          sa += va; sb += vb; saa += va * va; sbb += vb * vb; sab += va * vb;
        }
      }
      const ma = sa / cnt, mb = sb / cnt;
      const va = saa / cnt - ma * ma, vb = sbb / cnt - mb * mb;
      const cov = sab / cnt - ma * mb;
      acc += ((2 * ma * mb + C1) * (2 * cov + C2)) / ((ma * ma + mb * mb + C1) * (va + vb + C2));
      n += 1;
    }
  }
  return acc / n;
}
function mad(a, b) {
  let s = 0;
  for (let i = 0; i < a.length; i += 1) s += Math.abs(a[i] - b[i]);
  return s / a.length;
}

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));

async function capture(query, tag) {
  const url = `${BASE}/vr-lab?model=${encodeURIComponent(MODEL)}&orbit=1&${query}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, { timeout: 120000 });
  await sleep(1200);
  await page.evaluate(() => { window.__vrLab?.resetCamera?.(); window.__vrReset?.(); });
  await page.evaluate(() => window.__vrLab?.setOrbit?.(true));
  await sleep(SECS * 1000);
  const summary = await page.evaluate(() => window.__vrSummary?.());
  await page.evaluate(() => { window.__vrLab?.setOrbit?.(false); window.__vrLab?.resetCamera?.(); });
  await sleep(700);
  const file = resolve(OUT, `curve-${tag}.png`);
  await page.screenshot({ path: file });
  return { summary, file };
}

// 基线（全量、全关）
const base = await capture('vr=0', 'base');
const baseGray = await gray(base.file);

const rows = [];
// --combos=标签:query;标签:query  —— 用于预算 × renderScale 联合扫参
const combosArg = (process.argv.find((a) => a.startsWith('--combos=')) || '').slice('--combos='.length);
const combos = combosArg
  ? combosArg.split(';').filter(Boolean).map((s) => {
      const i = s.indexOf(':');
      return [s.slice(0, i), s.slice(i + 1)];
    })
  : [
      ['100%（无LoD）', 'vr=1&lod=0'],
      ['72%', 'vr=1&budget=0.12'],
      ['48%', 'vr=1&budget=0.08'],
      ['24%', 'vr=1&budget=0.04'],
    ];

for (const [label, q] of combos) {
  const tag = label.replace(/[^\w%]/g, '_');
  const r = await capture(q, tag);
  const g = await gray(r.file);
  rows.push({
    label,
    ssim: ssim(baseGray, g),
    mad: mad(baseGray, g),
    activeSplats: r.summary?.activeSplats.last ?? null,
    sortsPerSec: r.summary?.sortsPerSec ?? null,
    sortP50: r.summary?.sort.p50 ?? null,
    readP50: r.summary?.read.p50 ?? null,
  });
}

await browser.close();

const pad = (s, n) => String(s).padEnd(n, ' ');
console.log(`\n资产 ${MODEL}｜基线 activeSplats=${base.summary?.activeSplats.last}`);
console.log('-'.repeat(96));
console.log(pad('预算档', 16), pad('activeSplats', 14), pad('SSIM', 8), pad('MAD', 8), pad('sort/s', 8), pad('sort p50', 10), pad('read p50', 10));
console.log('-'.repeat(96));
for (const r of rows) {
  console.log(
    pad(r.label, 16),
    pad(r.activeSplats ?? '—', 14),
    pad(r.ssim.toFixed(4), 8),
    pad(r.mad.toFixed(2), 8),
    pad(r.sortsPerSec ?? '—', 8),
    pad(r.sortP50 ?? '—', 10),
    pad(r.readP50 ?? '—', 10),
  );
}
console.log('-'.repeat(96));
if (errs.length) console.log('pageerror:', errs.slice(0, 3));

