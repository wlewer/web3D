#!/usr/bin/env node
/**
 * 产品渲染路径探针（viewer26 / SuperSplat + PlayCanvas）
 * ---------------------------------------------------------------------------
 * 为什么需要：此前 17 个门禁全部只测 vr-lab（自研 WebGPU 渲染器），
 * **从未测过产品真正使用的 viewer26 路径**。用户指出"探针不完善"正指此。
 *
 * 本探针：加载 viewer26 + 指定 content（SOG/SPZ/PLY/lod-meta.json），测量：
 *   ① 渲染器路由（window.__wbLodRoute：isLod / gpuPresent / renderer）
 *   ② 是否就绪（画面非空）
 *   ③ 帧率（app 是否暴露统计；否则用 requestAnimationFrame 计数近似）
 *   ④ 画面统计（亮度/覆盖率/梯度）与后期处理是否生效
 *
 * 用法：HEADFUL=1 node scripts/probe-product-viewer.mjs
 *      CONTENT=/models/test.sog  SETTINGS=./settings.json
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const VIEWER = process.env.VIEWER || '/app/supersplat-viewer26/index.html';
const CONTENT = process.env.CONTENT || '/models/test.sog';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const DWELL = Number(process.env.DWELL || 20000);

const url = `${BASE}${VIEWER}?content=${encodeURIComponent(CONTENT)}&noui=1${process.env.EXTRA || ''}`;
console.log('URL:', url);

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const page = await browser.newPage({ viewport: null });
const errs = [];
page.on('console', (m) => { if (m.type() === 'error' && !/404|\(Not Found\)/.test(m.text())) errs.push(m.text().slice(0, 200)); });
page.on('pageerror', (e) => errs.push('PE: ' + String(e).slice(0, 200)));

const t0 = Date.now();
await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 240_000 });

// 等渲染器路由 + **画面真正出现内容**（轮询覆盖率，避免"canvas 在但全黑"误判为就绪）
let route = null;
let ready = false;
let readyMs = 0;
let firstCov = 0;
const deadline = Date.now() + DWELL;
const sampleCov = async () => page.evaluate(() => {
  const c = document.querySelector('canvas');
  if (!c) return 0;
  const W = 128, H = Math.max(2, Math.round((W * c.height) / c.width));
  const c2 = document.createElement('canvas'); c2.width = W; c2.height = H;
  const ctx = c2.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(c, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  let non = 0;
  for (let i = 0; i < W * H; i += 1) {
    const v = (d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114) / 255;
    if (v > 0.06) non += 1;
  }
  return non / (W * H);
}).catch(() => 0);

while (Date.now() < deadline) {
  await new Promise((r) => setTimeout(r, 700));
  const st = await page.evaluate(() => ({ route: window.__wbLodRoute ?? null, canvas: document.querySelectorAll('canvas').length })).catch(() => null);
  if (st?.route && !route) route = st.route;
  if (st?.canvas) {
    firstCov = await sampleCov();
    if (firstCov > 0.05) { ready = true; readyMs = Date.now() - t0; break; }
  }
}
if (!ready) readyMs = Date.now() - t0;

// 画面统计（从 canvas 读像素；PlayCanvas 用 WebGL，drawImage 通常可行）
await new Promise((r) => setTimeout(r, Number(process.env.STABLE || 6000)));
const stats = await page.evaluate(async () => {
  const c = document.querySelector('canvas');
  if (!c) return null;
  // 帧率近似：rAF 计数 2s
  const frames = await new Promise((res) => {
    let n = 0; const t1 = performance.now();
    const tick = () => { n += 1; if (performance.now() - t1 < 2000) requestAnimationFrame(tick); else res(n / ((performance.now() - t1) / 1000)); };
    requestAnimationFrame(tick);
  });
  const W = 256, H = Math.max(2, Math.round((W * c.height) / c.width));
  const c2 = document.createElement('canvas'); c2.width = W; c2.height = H;
  const ctx = c2.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(c, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  let sum = 0, grad = 0, nonBg = 0;
  for (let y = 0; y < H; y += 1) for (let x = 0; x < W; x += 1) {
    const o = (y * W + x) * 4;
    const v = (d[o] * 0.299 + d[o + 1] * 0.587 + d[o + 2] * 0.114) / 255;
    sum += v; if (v > 0.06) nonBg += 1;
    if (x + 1 < W) { const o2 = o + 4; grad += Math.abs(v - (d[o2] * 0.299 + d[o2 + 1] * 0.587 + d[o2 + 2] * 0.114) / 255); }
  }
  const n = W * H;
  return { fps: +frames.toFixed(1), luma: +(sum / n).toFixed(4), coverage: +(nonBg / n).toFixed(3), grad: +(grad / n).toFixed(5), size: [c.width, c.height] };
});

await page.screenshot({ path: resolve(OUT, `product-viewer-${Date.now()}.png`) });
await browser.close();

console.log(`渲染器路由: ${JSON.stringify(route)}`);
console.log(`首帧可见: ${ready ? '是' : '否'} · ${readyMs}ms · 画布 ${stats ? stats.size.join('×') : '?'}`);
if (stats) console.log(`画面: fps≈${stats.fps} · 亮度 ${stats.luma} · 覆盖 ${(stats.coverage * 100).toFixed(1)}% · 梯度 ${stats.grad}`);
if (errs.length) console.log(`错误(${errs.length}): ${errs.slice(0, 3).join(' | ')}`);

writeFileSync(resolve(OUT, `product-viewer-${Date.now()}.json`), JSON.stringify({ url, route, ready, readyMs, stats, errs }, null, 2));

const fails = [];
if (!ready) fails.push(`viewer26 未出画面（最长等 ${DWELL}ms，最后覆盖率 ${(firstCov * 100).toFixed(1)}%）`);
if (!route) fails.push('window.__wbLodRoute 未出现（渲染器路由未知）');
if (stats && stats.coverage < 0.05) fails.push(`画面几乎全黑（覆盖 ${stats.coverage}）`);
if (errs.length) fails.push(`关键 console 错误 ${errs.length} 条`);
if (fails.length) { console.error(`\n✗ ${fails.length} 项：`); for (const f of fails) console.error('  -', f); process.exit(1); }
console.log('\n✓ 产品渲染路径探针通过');
