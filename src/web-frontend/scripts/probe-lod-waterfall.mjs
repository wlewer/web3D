#!/usr/bin/env node
/**
 * LOD 首帧慢的诊断：抓 viewer26 加载 lod-meta 资产的请求瀑布
 * ---------------------------------------------------------------------------
 * 现象（§17.2）：LOD 只下 5.7MB，却要 17.4s 才出画；而同量级 SPZ 只要 1.75s。
 * 本探针记录每个请求的开始/结束时间与字节，输出：
 *   - 请求数、总字节、首帧时间
 *   - **串行度**：相邻请求的开始间隔最大值（大 ⇒ 一个接一个地请求，没有并发）
 *   - 慢请求 Top（谁拖住了时间）
 *
 * 用法：HEADFUL=1 node scripts/probe-lod-waterfall.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const CONTENT = process.env.CONTENT || '/app/_lod_lab/lod-meta.json';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const MAX_WAIT = Number(process.env.MAX_WAIT || 90_000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 读 lod-meta 的 bound 生成机位（否则取景看不到内容）
let extra = '';
try {
  const j = await (await fetch(BASE + CONTENT)).json();
  const b = j?.tree?.bound;
  if (b) {
    const c = [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2);
    const r = Math.max(...[0, 1, 2].map((i) => (b.max[i] - b.min[i]) / 2), 0.01);
    extra = '&camera=' + encodeURIComponent(JSON.stringify({ position: [c[0], c[1], c[2] + r * 2.4], angles: [0, 0, 0], fov: 48 }));
  }
} catch { /* ignore */ }

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
const cdp = await page.context().newCDPSession(page);
await cdp.send('Network.enable');

const t0 = Date.now();
const reqs = new Map(); // requestId → { url, start, end, bytes }
cdp.on('Network.requestWillBeSent', (e) => {
  reqs.set(e.requestId, { url: e.request.url, start: Date.now() - t0, end: null, bytes: 0 });
});
cdp.on('Network.responseReceived', (e) => {
  const r = reqs.get(e.requestId);
  if (r) r.end = Date.now() - t0;
});
cdp.on('Network.loadingFinished', (e) => {
  const r = reqs.get(e.requestId);
  if (r) { r.end = Date.now() - t0; r.bytes = e.encodedDataLength || 0; }
});

await page.goto(`${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(CONTENT)}&noui=1&noanim=1${extra}`,
  { waitUntil: 'domcontentloaded', timeout: 240_000 });

// 首帧可见
let firstMs = null;
const deadline = Date.now() + MAX_WAIT;
while (Date.now() < deadline) {
  await sleep(500);
  const buf = await page.screenshot({ type: 'png' }).catch(() => null);
  if (!buf) continue;
  if (imageStats(decodePng(buf)).coverage > 0.05) { firstMs = Date.now() - t0; break; }
}
const route = await page.evaluate(() => window.__wbLodRoute ?? null).catch(() => null);
await browser.close();

const list = [...reqs.values()].filter((r) => r.end != null);
const content = list.filter((r) => /lod-meta|meta\.json|\.webp|means|scales|quats|sh0|shN/i.test(r.url));
const totalMB = content.reduce((a, r) => a + r.bytes, 0) / 1048576;

// 串行度：内容请求按开始时间排序后的相邻间隔
const starts = content.map((r) => r.start).sort((a, b) => a - b);
let maxGap = 0, gapAt = 0;
for (let i = 1; i < starts.length; i += 1) {
  const g = starts[i] - starts[i - 1];
  if (g > maxGap) { maxGap = g; gapAt = starts[i]; }
}

// 慢请求 Top5
const slow = [...content].sort((a, b) => (b.end - b.start) - (a.end - a.start)).slice(0, 5);

console.log('渲染器路由:', JSON.stringify(route));
console.log(`首帧可见: ${firstMs} ms`);
console.log(`内容请求: ${content.length} 个 · 合计 ${totalMB.toFixed(2)} MB`);
console.log(`最大相邻开始间隔: ${maxGap} ms（在 ${gapAt} ms 处）⇒ 越大越说明"串行请求"`);
console.log('最慢的内容请求 Top5:');
for (const r of slow) {
  console.log(`  ${String(r.end - r.start).padStart(5)} ms · ${(r.bytes / 1024).toFixed(0).padStart(5)} KB · 起 ${r.start} ms · ${r.url.split('/').slice(-2).join('/')}`);
}
console.log('\n内容请求时间线（起→止）:');
for (const r of [...content].sort((a, b) => a.start - b.start).slice(0, 20)) {
  console.log(`  ${String(r.start).padStart(5)} → ${String(r.end).padStart(5)} ms  ${r.url.split('/').slice(-2).join('/')}`);
}

writeFileSync(resolve(OUT, `lod-waterfall-${Date.now()}.json`), JSON.stringify({ CONTENT, firstMs, route, content: content.map((r) => ({ url: r.url, start: r.start, end: r.end, kb: +(r.bytes / 1024).toFixed(1) })), maxGap, gapAt, totalMB: +totalMB.toFixed(2) }, null, 2));
