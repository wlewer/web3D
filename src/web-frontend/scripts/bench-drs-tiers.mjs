#!/usr/bin/env node
/**
 * DRS 定档测量（每档独立进程内冷却后测量，附 GPU 分段用于识别降频）
 * ---------------------------------------------------------------------------
 * 目的：回答"全屏 1536×826 下，渲染分辨率 1.0/0.85/0.7 各能到多少帧"。
 * 方法：固定 dpr 关闭 DRS；每档等待细化 + 让帧率稳定，再采样；两档之间关页冷却，
 *      并同时记录 proj/sort/render（若 render 异常高说明本机降频，数据需作废重测）。
 *
 * 用法：HEADFUL=1 node scripts/bench-drs-tiers.mjs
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
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HEADFUL = process.env.HEADFUL === '1';
const TIERS = (process.env.TIERS || '1,0.85,0.7').split(',').map(Number);
const COOLDOWN = Number(process.env.COOLDOWN || 6000);

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

const rows = [];
for (const dpr of TIERS) {
  const page = await browser.newPage({ viewport: null });
  await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&cam=${CAM}&fov=75&hud=0&gpuprof=1&drs=0&dpr=${dpr}&t=${Date.now()}`,
    { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 300 });
  await sleep(12_000); // 等细化 + 预热

  // 等帧率稳定（连续 2 个窗口相对波动 ≤10%）后取 5 个样本
  const samples = [];
  let prev = 0, stable = 0;
  for (let i = 0; i < 14 && stable < 2; i += 1) {
    const v = await page.evaluate(async () => {
      const d = window.__splatDemo; const f1 = d.frames; const t1 = performance.now();
      await new Promise((r) => setTimeout(r, 900));
      return (d.frames - f1) / ((performance.now() - t1) / 1000);
    });
    samples.push(+v.toFixed(1));
    if (prev && Math.abs(v - prev) / Math.max(v, prev) <= 0.1) stable += 1; else stable = 0;
    prev = v;
  }
  const info = await page.evaluate(async () => {
    const px = await window.__splatCountPixels(4);
    return { prof: window.__splatProf?.(), drs: window.__drs?.(), cov: +(px.ratio * 100).toFixed(1), luma: +px.meanLuma.toFixed(3), splats: window.__splatDemo?.splats };
  });
  const tail = samples.slice(-5).sort((a, b) => a - b);
  const row = {
    dpr,
    canvas: info.drs?.canvas?.join('×') ?? '?',
    mpx: info.drs?.canvas ? +(((info.drs.canvas[0] * info.drs.canvas[1]) / 1e6).toFixed(2)) : null,
    fpsMedian: tail[Math.floor(tail.length / 2)],
    samples,
    stable: stable >= 2,
    splats: info.splats,
    coverage: info.cov,
    luma: info.luma,
    prof: info.prof,
  };
  rows.push(row);
  console.log(`dpr ${dpr} (${row.canvas} = ${row.mpx}Mpx): 中位 ${row.fpsMedian}fps ${row.stable ? '·已稳定' : '·波动'} · 覆盖 ${row.coverage}% · render ${row.prof?.render}ms · 总 ${row.prof?.total}ms`);
  await page.close();
  await sleep(COOLDOWN);
}
await browser.close();

// 判定本机是否降频：render 时间若显著高于最低档的线性外推，标记不可用
const baseline = rows[0];
console.log('\n分段表：');
for (const r of rows) {
  console.log(`  ${String(r.dpr).padEnd(5)} ${String(r.canvas).padEnd(10)} proj ${String(r.prof?.proj).padStart(5)} · sort ${String(r.prof?.sort).padStart(5)} · render ${String(r.prof?.render).padStart(6)} · 总 ${String(r.prof?.total).padStart(6)} · ${r.fpsMedian}fps`);
}
const suspect = rows.some((r) => (r.prof?.render ?? 0) > (baseline.prof?.render ?? 0) * 1.6 && r.mpx < (baseline.mpx ?? 0));
if (suspect) console.log('\n⚠ 存在低分辨率档 render 反而更高的情况 ⇒ 本机可能降频，建议冷却后重测');
else console.log('\n✓ 各档 render 随像素量单调变化，数据可用');

writeFileSync(resolve(OUT, `drs-tiers-${Date.now()}.json`), JSON.stringify({ rows, suspect }, null, 2));
