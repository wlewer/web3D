#!/usr/bin/env node
/**
 * 时间稳定性探针（静止相机）
 * ---------------------------------------------------------------------------
 * 为什么重要：3DGS 若排序/量化不稳定，静止相机会出现"闪烁/蠕动"（shimmer），
 * 这是观感上最刺眼的问题之一，而静态截图与 PSNR(vs 基线) 都看不出来。
 *
 * 做法：静止相机下连续回读 N 帧（离屏纹理），计算相邻帧的 MAD / PSNR 与跨帧像素方差。
 * 断言：静止帧之间的差异应极小（MAD < 阈值、PSNR 高），否则说明存在时间噪声。
 *
 * 用法：HEADFUL=1 node scripts/probe-temporal-stability.mjs
 *      N=8 GAP=350 MAX_MAD=0.004
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const MF = process.env.MF || '/vrlab-tiles/euro-living/webgpu-tiles.json';
const CAM = process.env.CAM || '1.35,1.51,4.59,4.49,1.51,-1.72';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const N = Number(process.env.N ?? 8);
const GAP = Number(process.env.GAP || 350);
const MAX_MAD = Number(process.env.MAX_MAD || 0.0002); // 默认（冻结排序）应≈0；?staticskip=0 时约 0.0046（对照组）
const EXTRA = process.env.EXTRA || '';

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const page = await browser.newPage({ viewport: null });
await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&cam=${CAM}&fov=75&hud=0&gpuprof=1${EXTRA ? `&${EXTRA}` : ''}&t=${Date.now()}`,
  { waitUntil: 'domcontentloaded', timeout: 180_000 });
await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 });
// 等细化与 DRS 收敛（静止相机，画面不再变化）
await new Promise((r) => setTimeout(r, Number(process.env.DWELL || 14000)));

// 同步测量：暂停自动循环，每帧"渲染一次 + 等 GPU 完成 + 回读"，
// 否则回读会与正在进行的渲染竞争（撕裂），测出来的是测量误差而不是真实闪烁。
await page.evaluate(() => window.__pauseRender?.(true));
const frames = [];
for (let i = 0; i < N; i += 1) {
  const f = await page.evaluate(async () => {
    await window.__renderOnce?.();
    const r = await window.__gpuReadPixels();
    return { w: r.w, h: r.h, lum: r.lum };
  });
  frames.push(f);
  await new Promise((r) => setTimeout(r, GAP));
}
await page.evaluate(() => window.__pauseRender?.(false));
const info = await page.evaluate(() => ({ drs: window.__drs ? window.__drs() : null, splats: window.__splatDemo.splats }));
await browser.close();

// 相邻帧差异
const mad = [];
const psnr = [];
for (let i = 1; i < frames.length; i += 1) {
  const a = frames[i - 1].lum;
  const b = frames[i].lum;
  const n = Math.min(a.length, b.length);
  let s = 0, e = 0;
  for (let k = 0; k < n; k += 1) {
    const d = a[k] - b[k];
    s += Math.abs(d);
    e += d * d;
  }
  mad.push(s / n);
  const mse = e / n;
  psnr.push(mse > 1e-12 ? 10 * Math.log10(1 / mse) : 99);
}
// 跨帧方差（逐像素）
const n = frames[0].lum.length;
let varSum = 0;
for (let k = 0; k < n; k += 1) {
  let m = 0;
  for (const f of frames) m += f.lum[k];
  m /= frames.length;
  let v = 0;
  for (const f of frames) v += (f.lum[k] - m) ** 2;
  varSum += v / frames.length;
}
const meanVar = varSum / n;

const madAvg = mad.reduce((x, y) => x + y, 0) / mad.length;
const psnrMin = Math.min(...psnr);
const psnrAvg = psnr.reduce((x, y) => x + y, 0) / psnr.length;

console.log(`静止相机时间稳定性（${N} 帧，间隔 ${GAP}ms，内部 ${info.drs ? info.drs.canvas.join('×') : '?'}，高斯 ${info.splats.toLocaleString()}）`);
console.log(`  相邻帧 MAD 平均 ${madAvg.toFixed(6)}（最大 ${Math.max(...mad).toFixed(6)}）`);
console.log(`  相邻帧 PSNR 平均 ${psnrAvg.toFixed(2)}dB（最低 ${psnrMin.toFixed(2)}dB）`);
console.log(`  跨帧逐像素方差 ${meanVar.toExponential(2)}`);

const fails = [];
if (madAvg > MAX_MAD) fails.push(`相邻帧 MAD ${madAvg.toFixed(6)} > ${MAX_MAD}（存在时间噪声/闪烁）`);
if (meanVar > (Number(process.env.MAX_VAR || 1e-6))) fails.push(`跨帧方差 ${meanVar.toExponential(2)} 过大（画面在蠕动）`);

writeFileSync(resolve(OUT, `temporal-${Date.now()}.json`), JSON.stringify({ N, GAP, mad, psnr, meanVar, info, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ 时间稳定（回归基线内）：静止相机 MAD ${madAvg.toFixed(6)} ≤ ${MAX_MAD}，PSNR ${psnrMin.toFixed(1)}dB+`);
console.log('  ※ 抖动根因＝原子 scatter 槽位顺序不确定；默认用"静止冻结"消除（MAD=0），见文档 §7.10 / §7.11');
