#!/usr/bin/env node
/**
 * 首帧耗时分解（在 fork 引擎里做，不改 showcase）
 * ---------------------------------------------------------------------------
 * 把"首帧"拆成四段，看时间到底花在哪：
 *   ① 导航 → __wbLodRoute 可用（引擎引导完成）
 *   ② → 收到 viewer-first-frame（引擎自报首帧）
 *   ③ → 画布真的出现内容（截图覆盖率 > 阈值）
 *   ④ → 画面稳定
 *
 * 用法：HEADFUL=1 node scripts/probe-firstpaint-phases.mjs
 *      VIEWER=/app/supersplat-viewer-vr CONTENT=...
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const VIEWER = process.env.VIEWER || '/app/supersplat-viewer-vr/index.html';
const CONTENT = process.env.CONTENT || '/static-models/converted/%E6%A0%B8%E6%A1%83/lod-meta.json';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const MAX_WAIT = Number(process.env.MAX_WAIT || 60_000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// 相机：lod-meta bound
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

// 父页面侧接收引擎自报的信号
await page.addInitScript(() => {
  window.__phases = { navStart: performance.now(), msgs: [] };
  window.addEventListener('message', (e) => {
    if (typeof e.data === 'string' && /viewer|frame|ready/i.test(e.data)) {
      window.__phases.msgs.push({ at: performance.now(), data: e.data });
    }
  });
});

const t0 = Date.now();
await page.goto(`${BASE}${VIEWER}?content=${encodeURIComponent(CONTENT)}&noui=1&noanim=1${extra}`,
  { waitUntil: 'domcontentloaded', timeout: 240_000 });

let routeMs = null, ffMs = null, paintMs = null, stableMs = null;
let prevCov = null;
const deadline = Date.now() + MAX_WAIT;
while (Date.now() < deadline) {
  await sleep(250);
  const st = await page.evaluate(() => ({
    route: window.__wbLodRoute ? performance.now() : null,
    msgs: window.__phases?.msgs ?? [],
  })).catch(() => null);
  if (st?.route && routeMs == null) routeMs = Date.now() - t0;
  if (ffMs == null) {
    const ff = st?.msgs?.find((m) => String(m.data).includes('first-frame'));
    if (ff) ffMs = Date.now() - t0;
  }
  const buf = await page.screenshot({ type: 'png' }).catch(() => null);
  if (buf) {
    const c = imageStats(decodePng(buf)).coverage;
    if (paintMs == null && c > 0.05) paintMs = Date.now() - t0;
    if (paintMs != null && prevCov != null && Math.abs(c - prevCov) < 0.01) { stableMs = Date.now() - t0; break; }
    prevCov = c;
  }
}
const msgs = await page.evaluate(() => window.__phases?.msgs ?? []).catch(() => []);
await browser.close();

console.log(`查看器: ${VIEWER}`);
console.log(`① 路由就绪      : ${routeMs ?? '—'} ms`);
console.log(`② 引擎自报首帧  : ${ffMs ?? '—'} ms`);
console.log(`③ 画布有内容    : ${paintMs ?? '—'} ms`);
console.log(`④ 画面稳定      : ${stableMs ?? '—'} ms`);
console.log(`引擎消息: ${msgs.map((m) => `${Math.round(m.at)}:${m.data}`).slice(0, 8).join(' · ')}`);

writeFileSync(resolve(OUT, `firstpaint-phases-${Date.now()}.json`), JSON.stringify({ VIEWER, CONTENT, routeMs, ffMs, paintMs, stableMs, msgs }, null, 2));
