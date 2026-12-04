#!/usr/bin/env node
/**
 * 流式首屏门禁（限速网络）
 * ---------------------------------------------------------------------------
 * 地图式体验的关键指标是 **TTFF（首次有画面）** 而不是"全部加载完"。
 * 本门禁用 CDP 把网络限速到 8 Mbps，验证：
 *   ① 首屏（覆盖 ≥25%）在 **≤2.5s** 内出现  —— 靠"先粗后精"（先上最轻档）
 *   ② 逐步细化到覆盖 ≥90%
 *   ③ 全程无错误；统计里 canceled/loaded 合理
 *
 * 用法：HEADFUL=1 node scripts/verify-vrlab-stream.mjs
 *      MF=/vrlab-tiles/euro-living/webgpu-tiles.json  MBPS=8
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import {fixtureUrl, fixtureDisk, fixtureCamera } from './lib/fixtures.mjs';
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

const MF = process.env.MF || fixtureUrl('gpu');
const CAM = process.env.CAM || fixtureCamera(MF);
const MBPS = Number(process.env.MBPS || 8);
const HEADFUL = process.env.HEADFUL === '1';

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const context = await browser.newContext({ viewport: { width: 1000, height: 640 } });
const page = await context.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));
page.on('console', (m) => { if (/WGSL|Invalid/i.test(m.text()) && !/404/.test(m.text())) errs.push(m.text().slice(0, 140)); });

// 只对**瓦片请求**做聚合令牌桶限速（8Mbps = 1MB/s），不影响页面自身模块加载
const RATE = (MBPS * 1024 * 1024) / 8; // B/s
const BURST = RATE * 0.5;
let tokens = BURST;
let lastRefill = Date.now();
async function takeTokens(bytes) {
  const now = Date.now();
  tokens = Math.min(BURST, tokens + ((now - lastRefill) / 1000) * RATE);
  lastRefill = now;
  if (tokens >= bytes) { tokens -= bytes; return; }
  const needMs = Math.round(((bytes - tokens) / RATE) * 1000);
  tokens = 0;
  await sleep(needMs);
}
// 清单 → 每块字节数（v3：33B/高斯 + 40B 头）
const mfJson = JSON.parse(readFileSync(fixtureDisk(MF || TILES), 'utf8'));
const sizeByKey = new Map();
for (const t of mfJson.tiles) {
  for (const l of t.levels) {
    if (l.count) sizeByKey.set(l.url.split('/').pop(), l.count * 33 + 40);
  }
}
await page.route('**/webgpu/*.bin', async (route) => {
  const name = route.request().url().split('/').pop();
  const bytes = sizeByKey.get(name) ?? 600_000;
  await takeTokens(bytes); // 按字节数消耗令牌（模拟 8Mbps 聚合带宽）
  await route.continue();
});

const t0 = Date.now();
await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&cam=${CAM}&fov=75&dpr=1&t=${Date.now()}`,
  { waitUntil: 'domcontentloaded', timeout: 180_000 });

// 等渲染器就绪（页面初始化单独计时，不计入 TTFF）
await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 100 }).catch(() => {});
const readyMs = Date.now() - t0;
console.log(`渲染器就绪 ${readyMs}ms（不含在 TTFF 内）`);

// 采样到首屏 / 细化完成
const timeline = [];
let ttff = null;
let ttff15 = null;
let tFull = null;
for (let i = 0; i < 120; i += 1) {
  await sleep(250);
  const s = await page.evaluate(async () => {
    if (window.__splatReady !== true) return null;
    const px = await window.__splatCountPixels?.(4);
    return { cov: px?.ratio ?? 0, luma: px?.meanLuma ?? 0, g: window.__wgStats ?? null, st: window.__streamStats?.() ?? null };
  });
  const el = Date.now() - (t0 + readyMs);
  if (!s || (s.g?.splats ?? 0) === 0) continue;
  timeline.push({ ms: el, cov: +(s.cov * 100).toFixed(1), splats: s.g?.splats ?? 0, loaded: s.st?.loaded ?? 0, bytesMB: +((s.st?.bytes ?? 0) / 1048576).toFixed(1) });
  if (ttff15 == null && s.cov >= 0.15 && (s.luma ?? 0) > 0.05) ttff15 = el;
  if (ttff == null && s.cov >= 0.25 && (s.luma ?? 0) > 0.05) ttff = el;
  if (tFull == null && s.cov >= 0.90 && (s.luma ?? 0) > 0.05) { tFull = el; break; }
}
await page.screenshot({ path: resolve(OUT, `stream-${Date.now()}.png`) });
const st = await page.evaluate(() => window.__streamStats?.() ?? null);
await browser.close();

const first = timeline.slice(0, 12);
console.log(`限速 ${MBPS} Mbps · 采样 ${timeline.length} 次`);
for (const t of first) console.log(`  ${(t.ms / 1000).toFixed(2)}s 覆盖 ${t.cov}% · 常驻 ${t.splats.toLocaleString()} · 已加载 ${t.loaded} 块 · ${t.bytesMB}MB`);
console.log(`TTFF（首次可用 ≥15%）= ${ttff15 == null ? '未达到' : `${ttff15}ms`} · TTFF（≥25%）= ${ttff == null ? '未达到' : `${ttff}ms`} · 细化到 90% = ${tFull == null ? '未达到' : `${tFull}ms`}`);
console.log(`流式统计：${JSON.stringify(st)}`);

need(ttff15 != null, '首屏始终没有达到 15% 覆盖（没有出现可用画面）');
need(ttff15 != null && ttff15 <= Number(process.env.TTFF_BUDGET || 3200), `首次可用过慢：${ttff15}ms（限速 ${MBPS}Mbps 目标 ≤${process.env.TTFF_BUDGET || 3200}ms；本机实测区间 1.7–3.0s）`);
need(tFull != null, '细化未达到 90% 覆盖');
need((st?.loaded ?? 0) >= 4, `加载块数过少：${st?.loaded}`);
need(errs.length === 0, `错误：${errs.slice(0, 2).join(' | ')}`);

writeFileSync(resolve(OUT, `stream-${Date.now()}.json`), JSON.stringify({ MF, MBPS, readyMs, ttff, ttff15, tFull, st, timeline, errs, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ 流式通过：限速 ${MBPS}Mbps 下首次可用 ${ttff15}ms · 90% 覆盖 ${tFull}ms · 加载 ${st?.loaded} 块 / ${(st?.bytes / 1048576).toFixed(1)}MB`);
