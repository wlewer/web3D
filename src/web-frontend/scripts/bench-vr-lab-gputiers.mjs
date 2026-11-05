#!/usr/bin/env node
/**
 * 设备档位基准（严格口径）
 * ---------------------------------------------------------------------------
 * 为什么单独写：复用同一个 page 连续测多组参数时，先跑的组会被 GPU 升频/着色器编译拖慢，
 * 出现"同一配置 17fps / 44fps"的假结果（已踩过）。这里对每组：**全新浏览器上下文** + 预热 + 多次取中位。
 *
 * 用法：HEADFUL=1 node scripts/bench-vr-lab-gputiers.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HEADFUL = process.env.HEADFUL === '1';
const MF = '/vrlab-tiles/euro-living/webgpu-tiles.json';
const CAM = '&cam=1.35,1.51,4.59,4.49,1.51,-1.72&fov=75&gpuprof=1';
const TIERS = (process.env.TIERS || 'desktop,mobileHigh,mobileMid,mobileLow').split(',');
const REPS = Number(process.env.REPS || 3);

const results = {};
for (const tier of TIERS) {
  const runs = [];
  for (let r = 0; r < REPS; r += 1) {
    const browser = await pw.chromium.launch({
      channel: 'chrome',
      headless: !HEADFUL,
      args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
    });
    const page = await browser.newPage({ viewport: { width: 1000, height: 640 } });
    await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}${CAM}&devtier=${tier}&t=${Date.now()}`,
      { waitUntil: 'domcontentloaded', timeout: 180_000 });
    await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 });
    await sleep(8000); // 预热：GPU 升频 + 着色器缓存
    const f1 = await page.evaluate(() => window.__splatDemo.frames);
    await sleep(4000);
    const f2 = await page.evaluate(() => window.__splatDemo.frames);
    const prof = await page.evaluate(() => window.__splatProf?.() ?? null);
    const px = await page.evaluate(() => window.__splatCountPixels(4));
    const g = await page.evaluate(() => window.__wgStats ?? null);
    runs.push({ fps: (f2 - f1) / 4, prof, luma: px.meanLuma, ratio: px.ratio, splats: g?.splats ?? null });
    await browser.close();
  }
  runs.sort((a, b) => a.fps - b.fps);
  const med = runs[Math.floor(runs.length / 2)];
  results[tier] = { median: med, runs: runs.map((x) => +x.fps.toFixed(1)) };
  console.log(
    `${tier.padEnd(11)} fps 中位 ${med.fps.toFixed(1)}（样本 ${runs.map((x) => x.fps.toFixed(0)).join('/')}）` +
    ` · 绘制 ${med.prof?.render}ms · 投影 ${med.prof?.proj}ms · 排序 ${med.prof?.sort}ms · 亮度 ${med.luma}`,
  );
}

writeFileSync(resolve(OUT, `gputiers-${Date.now()}.json`), JSON.stringify(results, null, 2));
console.log('\n已写出 test-artifacts/gputiers-*.json');
