#!/usr/bin/env node
/**
 * 真机近似门禁（设备仿真 + CPU 节流 + 网络节流）
 * ---------------------------------------------------------------------------
 * 为什么需要：设备仿真只换了视口/DPR，CPU 与网络仍是本机满速，数字会明显偏乐观。
 * 这里用 CDP 打开**CPU 节流**与**网络节流**，得到"接近中端手机"的估计值。
 *
 * ⚠ 仍是仿真：GPU 是桌面核显而非手机 GPU，因此**帧率仅作下界参考**，
 *   首屏时间（受 CPU+网络支配）参考价值更高。
 *
 * 用法：HEADFUL=1 node scripts/verify-vrlab-realdevice-approx.mjs
 *      DEVICE="iPhone 13" CPU=6 NET=4g
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import {fixtureUrl, fixtureDisk, fixtureCamera } from './lib/fixtures.mjs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const MF = process.env.MF || fixtureUrl('gpu');
const CAM = process.env.CAM || fixtureCamera(MF);
const DEVICE = process.env.DEVICE || 'iPhone 13';
const CPU = Number(process.env.CPU || 6);         // CPU 节流倍率（6 ≈ 中端手机）
const NET = process.env.NET || '4g';              // 4g | 3g
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';

// 网络档位（下行/上行 bytes/s，延迟 ms）
const NET_PROFILES = {
  '4g': { downloadThroughput: (4 * 1024 * 1024) / 8, uploadThroughput: (1 * 1024 * 1024) / 8, latency: 120 },
  '3g': { downloadThroughput: (1.5 * 1024 * 1024) / 8, uploadThroughput: (750 * 1024) / 8, latency: 300 },
};

const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const dev = pw.devices[DEVICE];
if (!dev) { console.error(`未知设备 ${DEVICE}`); process.exit(1); }

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const ctx = await browser.newContext({ ...dev });
const page = await ctx.newPage();
const errs = [];
page.on('console', (m) => { if (m.type() === 'error' && !/404|favicon|butterfly|SPZ/.test(m.text())) errs.push(m.text().slice(0, 160)); });
page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

// ① CPU + 网络节流
const cdp = await ctx.newCDPSession(page);
await cdp.send('Emulation.setCPUThrottlingRate', { rate: CPU });
await cdp.send('Network.enable');
await cdp.send('Network.emulateNetworkConditions', { offline: false, ...NET_PROFILES[NET] });

const t0 = Date.now();
await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&cam=${CAM}&fov=75&hud=0&t=${Date.now()}`,
  { waitUntil: 'domcontentloaded', timeout: 240_000 });
const ready = await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 240_000, polling: 300 })
  .then(() => true).catch(() => false);
const readyMs = Date.now() - t0;

// 等流式收敛：覆盖率达到 85% 或超时（节流下瓦片到达慢，必须等）
let ttff = null;
let cov = 0;
for (let i = 0; i < 120; i += 1) {
  const st = await page.evaluate(async () => {
    const px = await window.__splatCountPixels(4);
    const s2 = window.__streamStats ? window.__streamStats() : null;
    return { cov: px.ratio, luma: px.meanLuma, inflight: s2 ? s2.inFlight : null, loaded: s2 ? s2.loaded : null, bytes: s2 ? s2.bytes : null };
  });
  cov = st.cov;
  if (ttff == null && st.cov >= 0.85 && st.luma > 0.05) ttff = Date.now() - t0 - readyMs;
  if (ttff != null && (st.inflight === 0 || st.inflight == null)) break;
  await new Promise((r) => setTimeout(r, 500));
}

// 稳定后测 4 个窗口
const samples = [];
for (let k = 0; k < 4; k += 1) {
  const v = await page.evaluate(async () => {
    const d = window.__splatDemo; const f1 = d.frames; const t1 = performance.now();
    await new Promise((r) => setTimeout(r, 1200));
    return (d.frames - f1) / ((performance.now() - t1) / 1000);
  });
  samples.push(+v.toFixed(1));
}
const info = await page.evaluate(async () => {
  const px = await window.__splatCountPixels(4);
  const s2 = window.__streamStats ? window.__streamStats() : null;
  return { cov: +(px.ratio * 100).toFixed(1), luma: +px.meanLuma.toFixed(3), splats: window.__splatDemo.splats, od: (await window.__splatOverdraw()).overdraw, canvas: [document.querySelector("canvas").width, document.querySelector("canvas").height], bytes: s2 ? s2.bytes : 0, loaded: s2 ? s2.loaded : 0 };
});
await browser.close();
samples.sort((a, b) => a - b);
const fpsBest = samples[samples.length - 1];
const fpsMedian = samples[Math.floor(samples.length / 2)];

console.log(`设备仿真 ${DEVICE} + CPU 节流 ${CPU}× + 网络 ${NET}`);
console.log(`  画布 ${info.canvas.join('×')} · 高斯 ${info.splats.toLocaleString()} · overdraw ${info.od}×`);
console.log(`  就绪 ${readyMs}ms · 首屏(≥85%) ${ttff}ms · 覆盖 ${info.cov}% · 亮度 ${info.luma}`);
console.log(`  fps 样本 ${samples.join('/')} → 中位 ${fpsMedian} / 最好 ${fpsBest}`);
const mbps2 = (NET_PROFILES[NET].downloadThroughput * 8) / 1e6;
const expect2 = (info.bytes * 8) / (mbps2 * 1e6) * 1000 + NET_PROFILES[NET].latency;
console.log(`  带宽下限：${(info.bytes / 1048576).toFixed(1)}MB @${mbps2}Mbps ⇒ 理论 ${Math.round(expect2)}ms，实测首屏 ${ttff}ms（效率 ${ttff ? (expect2 / ttff * 100).toFixed(0) : '?'}%）`);

need(info.cov >= 85, `覆盖 ${info.cov}% < 85%`);
// 带宽物理下限：TTFF 至少需要下载 bytes 的时间 ⇒ 断言"不超过理论值 2 倍 + 2s"
const mbps = (NET_PROFILES[NET].downloadThroughput * 8) / 1e6;
const expectedMs = (info.bytes * 8) / (mbps * 1e6) * 1000 + NET_PROFILES[NET].latency;
need(ttff != null && ttff <= expectedMs * 2 + 2000,
  `首屏 ${ttff}ms 超出带宽下限的 2 倍（理论 ${Math.round(expectedMs)}ms，${(info.bytes / 1048576).toFixed(1)}MB @${mbps}Mbps）`);
need(fpsMedian >= 10, `fpsMedian ${fpsMedian} < 10`);
need(errs.length === 0, `console 错误：${errs[0]}`);

writeFileSync(resolve(OUT, `realdevice-approx-${Date.now()}.json`), JSON.stringify({ DEVICE, CPU, NET, readyMs, ttff, info, samples, errs, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ 真机近似通过：覆盖 ${info.cov}% · 首屏 ${ttff}ms · fps 中位 ${fpsMedian}（CPU ${CPU}× / ${NET} 节流）`);
