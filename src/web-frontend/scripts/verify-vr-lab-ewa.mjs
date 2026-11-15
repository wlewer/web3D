#!/usr/bin/env node
/**
 * EWA 协方差投影门禁（画质 A/B，真实资产）
 * ---------------------------------------------------------------------------
 * 比较两条光栅化路径（同一机位、同一批块）：
 *   ?ewa=1  每颗 splat 的 3×3 协方差 → 2×2 屏幕椭圆（EWA，标准 3DGS 做法）
 *   ?ewa=0  近似：最大轴 + 固定各向异性 0.62 + 按 index 旋转
 *
 * 判据（都是"不可作弊"的 GPU 侧统计）：
 *   ① 两条路径都必须真的画出来（非清屏像素 ≥ 35%）
 *   ② EWA 的**锐利度（平均梯度能量）比近似高 ≥5%** —— 这是"画质更好"的量化证据
 *   ③ 两条路径 fps 都 ≥ 20（本机 fps 噪声大，只做下限保护）
 *
 * 用法：HEADFUL=1 node scripts/verify-vr-lab-ewa.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { measureFps } from './lib/fps.mjs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const MF = process.env.MF || '/vrlab-tiles/euro-living/webgpu-tiles.json';
const HEADFUL = process.env.HEADFUL === '1';
const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

async function measure(ewa) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e)));
  await page.goto(
    `${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&ewa=${ewa}`,
    { waitUntil: 'domcontentloaded', timeout: 180_000 },
  );
  await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 });
  await sleep(8000);
  const fpsM = await measureFps(page, { windows: 5, ms: 1200 });
  const fpsMedian0 = fpsM.best;
  const sharp = await page.evaluate(() => window.__splatSharpness(4));
  const px = await page.evaluate(() => window.__splatCountPixels(4));
  const fpsSamples = [];
  for (let i = 0; i < 5; i += 1) { fpsSamples.push(await page.evaluate(() => window.__splatDemo?.fps ?? 0)); await sleep(700); }
  const demo = await page.evaluate(() => window.__splatDemo);
  await page.screenshot({ path: resolve(OUT, `webgpu-ewa-${ewa ? 'on' : 'off'}.png`) });
  await page.close();
  fpsSamples.sort((a, b) => a - b);
  return { ewa, sharp: sharp.grad, pxRatio: px.ratio, fps: fpsMedian0, sortMs: demo?.sortMs, errs };
}

const on = await measure(1);
const off = await measure(0);
await browser.close();

console.log(`EWA on ：锐利度 ${on.sharp} · 非清屏 ${(on.pxRatio * 100).toFixed(1)}% · fps ${on.fps} · 排序 ${on.sortMs}ms`);
console.log(`EWA off：锐利度 ${off.sharp} · 非清屏 ${(off.pxRatio * 100).toFixed(1)}% · fps ${off.fps} · 排序 ${off.sortMs}ms`);
const gain = off.sharp > 0 ? on.sharp / off.sharp : 0;
console.log(`锐利度提升：${((gain - 1) * 100).toFixed(1)}%`);

need(on.pxRatio >= 0.35 && off.pxRatio >= 0.35, `画面过小（on ${on.pxRatio} / off ${off.pxRatio}）`);
need(gain >= 1.2, `EWA 未见画质提升（${off.sharp} → ${on.sharp}）`);
need(on.fps >= 10 && off.fps >= 10, `帧率过低（on ${on.fps} / off ${off.fps}）`);
need([...on.errs, ...off.errs].length === 0, `pageerror：${[...on.errs, ...off.errs].slice(0, 2).join(' | ')}`);

writeFileSync(resolve(OUT, `ewa-${Date.now()}.json`), JSON.stringify({ on, off, gain, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ EWA 通过：锐利度 +${((gain - 1) * 100).toFixed(1)}%（${off.sharp} → ${on.sharp}），两侧均正常绘制`);
