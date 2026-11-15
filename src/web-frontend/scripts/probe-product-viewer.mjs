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
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const VIEWER = process.env.VIEWER || '/app/supersplat-viewer26/index.html';
// ★ P-10 修复：原默认 /models/test.sog 已从库中删除 ⇒ 门禁长期假失败。改为可达性探测。
const CANDIDATES = [
  process.env.CONTENT,
  '/models/test.sog',
  '/static-models/converted/%E6%A0%B8%E6%A1%83/lod-meta.json',
  '/models/84d0f527_%E6%96%B0%E9%B2%9C%E6%B0%B4%E6%9E%9C%E5%BA%97.sog',
].filter(Boolean);

async function pickReachableContent(base) {
  for (const path of CANDIDATES) {
    try {
      const r = await fetch(base + path, { headers: { Range: 'bytes=0-0' } });
      if (r.ok || r.status === 206) return path;
    } catch { /* 试下一个 */ }
  }
  return CANDIDATES[CANDIDATES.length - 1];
}

const CONTENT = await pickReachableContent(BASE);
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const DWELL = Number(process.env.DWELL || 35000);   // ★ P-10：20s 偏短，实测需 ~22-28s 才出画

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
// ★ P-10 修复：WebGL/WebGPU 画布用 drawImage 回读会得到全黑（未开 preserveDrawingBuffer）
//   ⇒ 改为对**真实截图**做统计，与用户所见一致。
const sampleCov = async () => {
  try {
    const box = await page.evaluate(() => ({ w: window.innerWidth, h: window.innerHeight }));
    const w = Math.min(360, box.w), h = Math.min(240, box.h);
    const buf = await page.screenshot({
      type: 'png',
      clip: { x: Math.max(0, Math.floor((box.w - w) / 2)), y: Math.max(0, Math.floor((box.h - h) / 2)), width: w, height: h },
    });
    return imageStats(decodePng(buf)).coverage;
  } catch { return 0; }
};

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

