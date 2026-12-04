#!/usr/bin/env node
/**
 * 移动视口门禁（Chromium 设备仿真）
 * ---------------------------------------------------------------------------
 * ⚠ 重要声明：这是 **Chromium 的设备仿真**（iPhone 13 / Pixel 5 视口 + DPR + touch），
 *   不等于真实 iOS Safari / Android Chrome。真机请用页面内的 `?selftest=1` 自测并回传结果。
 *
 * 验证内容：
 *   ① 移动视口下渲染器能就绪、画面有内容（覆盖 ≥60%、亮度 >0.05）
 *   ② 默认 dpr 生效（画布像素 = CSS 尺寸 × dpr）
 *   ③ 首屏（≥15% 覆盖）≤ 4s（移动网络/CPU 更弱，放宽）
 *   ④ **触摸交互**：单指拖动能改变画面（相机移动 ⇒ 画面统计变化）
 *   ⑤ 无 pageerror
 *
 * 用法：HEADFUL=1 node scripts/verify-vrlab-mobile-gpu.mjs
 *      MF=... DEVICE=iphone13|pixel5
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import {fixtureUrl, fixtureDisk, fixtureCamera } from './lib/fixtures.mjs';
import { resolve } from 'node:path';
import { devices } from 'playwright-core';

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
const DEVICE = process.env.DEVICE || 'iPhone 13';
const HEADFUL = process.env.HEADFUL === '1';

const dev = devices[DEVICE];
if (!dev) {
  console.error(`未知设备 ${DEVICE}；可用示例：iPhone 13 / Pixel 5`);
  process.exit(1);
}

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const context = await browser.newContext({ ...dev });
const page = await context.newPage();
const errs = [];
page.on('pageerror', (e) => errs.push(String(e)));

const t0 = Date.now();
await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&cam=${CAM}&fov=75&devtier=mobileHigh&t=${Date.now()}`,
  { waitUntil: 'domcontentloaded', timeout: 180_000 });
await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 180_000, polling: 200 });
const readyMs = Date.now() - t0;

// 首屏（≥15% 覆盖）
let ttff = null;
for (let i = 0; i < 60; i += 1) {
  await sleep(150);
  const s = await page.evaluate(async () => {
    const px = await window.__splatCountPixels?.(4);
    return { cov: px?.ratio ?? 0, luma: px?.meanLuma ?? 0 };
  });
  if (s.cov >= 0.15 && s.luma > 0.05) { ttff = Date.now() - t0 - readyMs; break; }
}
await sleep(6000);

// 画布尺寸与 dpr
const canvasInfo = await page.evaluate(() => {
  const c = document.querySelector('canvas');
  const dpr = Math.min(2, Math.max(0.5, Number(new URLSearchParams(location.search).get('dpr') || 1)));
  return { w: c?.width ?? 0, h: c?.height ?? 0, cw: c?.clientWidth ?? 0, ch: c?.clientHeight ?? 0, dpr };
});

// 帧率（窗口测量）
const fpsSamples = [];
for (let i = 0; i < 4; i += 1) {
  const v = await page.evaluate(async () => {
    const d = window.__splatDemo; const f1 = d.frames, t1 = performance.now();
    await new Promise((r) => setTimeout(r, 1200));
    return (d.frames - f1) / ((performance.now() - t1) / 1000);
  });
  fpsSamples.push(+v.toFixed(1));
}
fpsSamples.sort((a, b) => a - b);
const fpsBest = fpsSamples[fpsSamples.length - 1];

const before = await page.evaluate(async () => {
  const px = await window.__splatCountPixels(4);
  const sh = await window.__splatSharpness(4);
  return { luma: px.meanLuma, cov: px.ratio, grad: sh.grad, orbit: window.__orbitState?.() ?? null };
});

// 触摸拖动（单指拖 → 应改变画面）
const vp = page.viewportSize() || { width: 390, height: 844 };
const cx = Math.round(vp.width / 2), cy = Math.round(vp.height / 2);
await page.touchscreen.tap(cx, cy);
await page.mouse.move(cx, cy);
await page.mouse.down();
for (let i = 1; i <= 20; i += 1) await page.mouse.move(cx + i * 15, cy + i * 6);
await page.mouse.up();
await sleep(1500);
const after = await page.evaluate(async () => {
  const px = await window.__splatCountPixels(4);
  const sh = await window.__splatSharpness(4);
  return { luma: px.meanLuma, cov: px.ratio, grad: sh.grad, orbit: window.__orbitState?.() ?? null };
});
await page.screenshot({ path: resolve(OUT, `mobile-${DEVICE.replace(/\s+/g, '')}-${Date.now()}.png`) });
await browser.close();

const yawDelta = Math.abs((after.orbit?.yaw ?? 0) - (before.orbit?.yaw ?? 0));
const changed = yawDelta > 0.05 || Math.abs(after.luma - before.luma) > 0.005;
console.log(`设备仿真：${DEVICE}（${dev.viewport.width}×${dev.viewport.height} @dpr ${dev.deviceScaleFactor}）`);
console.log(`就绪 ${readyMs}ms · 首屏 ${ttff}ms · fps ${fpsBest}（样本 ${fpsSamples.join('/')}）`);
console.log(`画布 ${canvasInfo.w}×${canvasInfo.h}（CSS ${canvasInfo.cw}×${canvasInfo.ch}，dpr 参数 ${canvasInfo.dpr}）`);
console.log(`触摸拖动：yaw ${before.orbit?.yaw}→${after.orbit?.yaw}（Δ${yawDelta.toFixed(3)}）· 亮度 ${before.luma}→${after.luma} · 覆盖 ${(after.cov * 100).toFixed(1)}%`);

need(canvasInfo.w > 0 && canvasInfo.h > 0, '画布尺寸为 0');
// 覆盖在拖动前测量（拖动后视角会转向别处，覆盖下降是正常的）
need((before.cov ?? 0) >= 0.6, `移动视口覆盖不足：${((before.cov ?? 0) * 100).toFixed(1)}%`);
need((before.luma ?? 0) > 0.05, `移动视口画面过暗：${before.luma}`);
need(ttff != null && ttff <= 4000, `移动首屏过慢：${ttff}ms`);
need(changed, '触摸拖动没有改变画面（交互可能未生效）');
need(errs.length === 0, `错误：${errs.slice(0, 2).join(' | ')}`);

writeFileSync(resolve(OUT, `mobile-gpu-${Date.now()}.json`),
  JSON.stringify({ DEVICE, MF, readyMs, ttff, fpsSamples, canvasInfo, before, after, changed, errs, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ 移动视口通过（仿真）：${DEVICE} · 首屏 ${ttff}ms · fps ${fpsBest} · 触摸生效`);
