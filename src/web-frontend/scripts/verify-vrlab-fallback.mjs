#!/usr/bin/env node
/**
 * 渲染路径自动回退门禁
 * ---------------------------------------------------------------------------
 * 目的：真机上不一定有 WebGPU（iOS < 18 / 关闭硬件加速的 Android）。
 * 断言：
 *   ① 有 WebGPU ⇒ 走 WebGPU 路径（`__vrPath === 'webgpu'`，且存在 gpu-lab iframe 并能就绪）
 *   ② 无 WebGPU ⇒ **自动回退 WebGL2**（`__vrPath === 'webgl2'`，无 iframe，且 WebGL 画布存在）
 *   ③ 无 WebGPU 且 `?fallback=0` ⇒ 仍强行走 GPU 路径（iframe 存在），用于对照/调试
 *   ④ 两种情形都不得有 console 错误
 *
 * 用法：HEADFUL=1 node scripts/verify-vrlab-fallback.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fixtureUrl, fixtureDisk } from './lib/fixtures.mjs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const TILES = process.env.TILES || fixtureUrl('gpu');
const POSE = process.env.POSE || '1.35,1.51,4.59,4.49,1.51,-1.72';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HEADFUL = process.env.HEADFUL === '1';
const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const url = (extra = '') => `${BASE}/vr-lab?tiles=${encodeURIComponent(TILES)}&pose=${POSE}&vr=1&gpu=1&hud=0${extra}&t=${Date.now()}`;

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

async function open(blockWebGpu, extra = '', waitMs = 14000) {
  const page = await browser.newPage({ viewport: null });
  const errs = [];
  page.on('console', (m) => {
    const t = m.text();
    // 过滤与本门禁无关的噪音：Base3DViewer 的 spz 加载中断、404 资源等
    if (m.type() !== 'error') return;
    if (/404|favicon|butterfly|SPZ|AbortError|Splat model load error|Base3DViewer|dispose/.test(t)) return;
    errs.push(t.slice(0, 160));
  });
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
  if (blockWebGpu) {
    await page.addInitScript(() => {
      try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch { /* 忽略 */ }
    });
  }
  await page.goto(url(extra), { waitUntil: 'domcontentloaded', timeout: 180_000 });
  await sleep(waitMs);
  const st = await page.evaluate(() => ({
    path: window.__vrPath ?? null,
    iframes: document.querySelectorAll('iframe').length,
    canvases: document.querySelectorAll('canvas').length,
  }));
  await page.close();
  return { ...st, errs };
}

// ① 有 WebGPU
const a = await open(false);
console.log(`有 WebGPU：path=${a.path} iframes=${a.iframes} canvases=${a.canvases}`);
need(a.path === 'webgpu', `有 WebGPU 却没走 WebGPU 路径（path=${a.path}）`);
need(a.iframes >= 1, '有 WebGPU 时应渲染 gpu-lab iframe');
need(a.errs.length === 0, `有 WebGPU 时出现错误：${a.errs[0]}`);

// ② 无 WebGPU（默认回退）
const c = await open(true);
console.log(`无 WebGPU：path=${c.path} iframes=${c.iframes} canvases=${c.canvases}`);
need(c.path === 'webgl2', `无 WebGPU 时应回退 webgl2（实际 ${c.path}）`);
need(c.iframes === 0, '无 WebGPU 回退时不应再有 iframe');
need(c.canvases >= 1, '无 WebGPU 回退时应有 WebGL 画布');
need(c.errs.length === 0, `回退路径出现错误：${c.errs[0]}`);

// ③ 无 WebGPU + ?fallback=0（强制不降级）
const f = await open(true, '&fallback=0');
console.log(`无 WebGPU + fallback=0：path=${f.path} iframes=${f.iframes}`);
need(f.path === 'webgpu', `?fallback=0 时应强制 GPU 路径（实际 ${f.path}）`);
need(f.iframes >= 1, '?fallback=0 时应有 iframe（内部会给出 WebGPU 不可用提示）');

await browser.close();
writeFileSync(resolve(OUT, `fallback-${Date.now()}.json`), JSON.stringify({ a, c, f, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项未通过：`);
  for (const m of fails) console.error('  -', m);
  process.exit(1);
}
console.log('\n✓ 回退门禁通过：有 WebGPU 走 GPU 路径；无 WebGPU 自动回退 WebGL2；?fallback=0 可强制不降级');
