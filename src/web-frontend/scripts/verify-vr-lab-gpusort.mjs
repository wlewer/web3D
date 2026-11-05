#!/usr/bin/env node
/**
 * WebGPU 排序微基准门禁
 * ---------------------------------------------------------------------------
 * 目的：把"每帧排序"从渲染管线里剥出来单独量，回答"我们离 GPU 化还差多少"。
 *   同一批 N 个深度键：**CPU 8-bit 基数排序** vs **WebGPU compute 直方图计数排序**。
 *
 * 口径（写清，避免误读）：
 *   - 只测"排序本身"：不搬载荷、不读回结果（真实渲染里排序结果直接喂 indirect draw，无需回读）；
 *   - GPU 端键值**预先上传**（真实场景每帧要重传约 4B/高斯，本基准不含这部分）；
 *   - GPU 实现是 11-bit 键（2048 桶）的**吞吐代理**，不是完整稳定 32-bit radix sort。
 *
 * 判据：N=1,000,000 时 GPU ≤ CPU × 0.5（即至少 2× 提速）；且存在可达的 WebGPU 适配器。
 *
 * 用法：HEADFUL=1 node scripts/verify-vr-lab-gpusort.mjs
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
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const HEADFUL = process.env.HEADFUL === '1';
const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-webgpu', '--enable-unsafe-swiftshader'],
});
const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));

await page.goto(`${BASE}/webgpu-sort-bench.html`, { waitUntil: 'domcontentloaded', timeout: 60_000 });
await page.waitForFunction(() => window.__sortBench?.done === true, undefined, { timeout: 240_000, polling: 500 });
const res = await page.evaluate(() => window.__sortBench);
const rows = res?.rows ?? [];
await page.screenshot({ path: resolve(OUT, 'webgpu-sort-bench.png') });
await browser.close();

console.log('N\t\tCPU(ms)\tGPU(ms)\t提速');
for (const r of rows) {
  const sp = r.gpuP50 ? (r.cpuP50 / r.gpuP50).toFixed(1) + '×' : '—';
  console.log(`${r.n.toLocaleString()}\t${r.cpuP50}\t${r.gpuP50 ?? 'n/a'}\t${sp}`);
}

const at1M = rows.find((r) => r.n === 1_000_000);
need(!!at1M, '缺少 N=1,000,000 的测量结果');
need(!!at1M?.gpuP50, `WebGPU 不可用（${at1M?.gpuWhy ?? '未知'}）`);
if (at1M?.gpuP50) {
  need(at1M.gpuP50 <= at1M.cpuP50 * 0.5, `GPU 排序未达 2× 提速（CPU ${at1M.cpuP50}ms vs GPU ${at1M.gpuP50}ms）`);
}
need(errs.length === 0, `页面报错：${errs.slice(0, 2).join(' | ')}`);

const artifact = { rows, errs, fails, at: new Date().toISOString() };
writeFileSync(resolve(OUT, `gpusort-${Date.now()}.json`), JSON.stringify(artifact, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
const sp1m = (at1M.cpuP50 / at1M.gpuP50).toFixed(1);
console.log(`\n✓ WebGPU 排序微基准通过：N=1M 时 CPU ${at1M.cpuP50}ms → GPU ${at1M.gpuP50}ms（${sp1m}×）`);
