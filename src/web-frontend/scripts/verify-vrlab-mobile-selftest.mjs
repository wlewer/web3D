#!/usr/bin/env node
/**
 * 移动端自测门禁（Chromium 设备仿真）
 * ---------------------------------------------------------------------------
 * ⚠ 这是**设备仿真**（视口 + DPR + touch），不等于真实 iOS Safari / Android Chrome。
 *   真机请用页面内的 `?selftest=1` 自行跑一次，把 JSON 回传。
 *
 * 断言（每个设备）：
 *   ① 走自动档位（不传 devtier）后仍能就绪并出画面（覆盖 ≥90%）
 *   ② 支持 WebGPU（仿真环境），或明确回退（caps.hasWebGPU=false 时要求回退可用）
 *   ③ fpsBest ≥ 30 且 fpsMedian ≥ 25
 *   ④ 首屏 ≤ 2500ms
 *   ⑤ overdraw > 1（确认真在混合）
 *   ⑥ 无 console/page 错误
 *
 * 用法：HEADFUL=1 node scripts/verify-vrlab-mobile-selftest.mjs
 *      DEVICES="iPhone 13,Pixel 5"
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
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const DEVICES = (process.env.DEVICES || 'iPhone 13,Pixel 5').split(',').map((s) => s.trim());

const MIN_FPS_BEST = Number(process.env.MIN_FPS_BEST || 30);
const MIN_FPS_MED = Number(process.env.MIN_FPS_MED || 25);
const MAX_TTFF = Number(process.env.MAX_TTFF || 2500);
const MIN_COVERAGE = Number(process.env.MIN_COVERAGE || 90);

const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

const rows = [];
for (const name of DEVICES) {
  const dev = pw.devices[name];
  if (!dev) { fails.push(`未知设备 ${name}`); continue; }
  const ctx = await browser.newContext({ ...dev });
  const page = await ctx.newPage();
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/404|favicon|butterfly|SPZ/.test(m.text())) errs.push(m.text().slice(0, 160)); });
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
  // 注意：不传 devtier ⇒ 走"按设备自动选档"
  const url = `${BASE}/gpu-lab?wgTiles=${encodeURIComponent(MF)}&cam=${CAM}&fov=75&selftest=1&hud=1&t=${Date.now()}`;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 180_000 });
  const ok = await page.waitForFunction(() => window.__selfTestResult != null, undefined, { timeout: 180_000, polling: 500 })
    .then(() => true).catch(() => false);
  if (!ok) {
    fails.push(`${name}: 自测未完成（__selfTestResult 未产生）`);
    await ctx.close();
    continue;
  }
  const r = await page.evaluate(() => window.__selfTestResult);
  const drs = await page.evaluate(() => (window.__drs ? window.__drs() : null));
  rows.push({ name, ...r, drs, errs });
  await ctx.close();
}
await browser.close();

console.log('设备仿真自测结果：');
for (const r of rows) {
  console.log(`  ${r.name.padEnd(10)} dpr ${Number(r.dpr).toFixed(2)} · 画布 ${r.canvas} · drs ${r.drs ? `${r.drs.scale}/${r.drs.min}` : '?'} · fps ${r.fpsBest}/${r.fpsMedian} · 首屏 ${r.ttffMs}ms · 覆盖 ${r.coverage}% · 高斯 ${r.splats} · overdraw ${r.overdraw} · WebGPU ${r.caps?.hasWebGPU}`);
}

for (const r of rows) {
  need(r.caps?.hasWebGPU === true, `${r.name}: 仿真环境应支持 WebGPU（caps.hasWebGPU=${r.caps?.hasWebGPU}）`);
  need((r.fpsBest ?? 0) >= MIN_FPS_BEST, `${r.name}: fpsBest ${r.fpsBest} < ${MIN_FPS_BEST}`);
  need((r.fpsMedian ?? 0) >= MIN_FPS_MED, `${r.name}: fpsMedian ${r.fpsMedian} < ${MIN_FPS_MED}`);
  need((r.ttffMs ?? 1e9) <= MAX_TTFF, `${r.name}: 首屏 ${r.ttffMs}ms > ${MAX_TTFF}ms`);
  need((r.coverage ?? 0) >= MIN_COVERAGE, `${r.name}: 覆盖 ${r.coverage}% < ${MIN_COVERAGE}%`);
  need((r.overdraw ?? 0) > 1, `${r.name}: overdraw ${r.overdraw} 异常（未真正混合？）`);
  need((r.errs ?? []).length === 0, `${r.name}: console 错误：${(r.errs ?? [])[0]}`);
}

writeFileSync(resolve(OUT, `mobile-selftest-${Date.now()}.json`), JSON.stringify({ rows, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const f of fails) console.error('  -', f);
  process.exit(1);
}
console.log(`\n✓ 移动端自测通过（仿真）：${rows.length} 台设备均满足 覆盖≥${MIN_COVERAGE}% / fps≥${MIN_FPS_BEST} / 首屏≤${MAX_TTFF}ms`);
