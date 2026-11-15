#!/usr/bin/node
/**
 * 临时取证：三档同机位截图（基线 / 优化无LoD / 优化含LoD）
 * 目的：判定 SSIM 0.63 是"我们的 bug"还是"Spark LoD 渲染差异"
 * 用法：node scripts/_probe-vrlab-shots.mjs [--budget=0.08]
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
const BUDGET = (process.argv.find((a) => a.startsWith('--budget=')) || '--budget=0.08').split('=')[1];
const MODEL = (process.argv.find((a) => a.startsWith('--model=')) || '--model=/models/butterfly-ai.spz').split('=')[1];
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const variants = [
  ['base', `vr=0`],
  ['q1', `vr=1&lod=0`],
  ['q2', `vr=1&budget=${BUDGET}`],
];

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('pageerror', (e) => console.log('pageerror:', String(e)));

for (const [name, q] of variants) {
  const url = `${BASE}/vr-lab?model=${encodeURIComponent(MODEL)}&orbit=1&${q}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, { timeout: 120000 });
  await sleep(1500);
  await page.evaluate(() => {
    window.__vrLab?.setOrbit?.(false);
    window.__vrLab?.resetCamera?.();
  });
  await sleep(800);
  const info = await page.evaluate(() => {
    const l = window.__vrLab;
    const s = l?.spark;
    return {
      enableLod: !!s?.enableLod,
      lodSplatCount: s?.lodSplatCount ?? null,
      activeSplats: s?.activeSplats ?? null,
      maxSplats: s?.maxSplats ?? null,
      displayNumSplats: s?.display?.numSplats ?? null,
    };
  });
  const file = resolve(OUT, `vrlab-shot-${name}.png`);
  await page.screenshot({ path: file });
  console.log(name, JSON.stringify(info), '→', file);
}
await browser.close();

