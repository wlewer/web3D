#!/usr/bin/env node
/**
 * 移动端预览探针（后台 /admin/mobile 的"手机尺寸预览"，与 App 同款 viewer26 引擎）
 * ---------------------------------------------------------------------------
 * 为什么不直接拼参数：用户要求走真实入口；后台预览就是"手机端测试"的官方入口，
 * 它用同一个 viewer26 引擎 + 手机壳尺寸，能代表手机端实际观感。
 *
 * 流程：快速登录 → /admin/mobile → 点模型「预览」→ 等手机预览 iframe 出画 →
 *      读 __wbLodRoute / __wbCam，测 fps 与画面统计（截图 + PNG 解码，含稳定帧守卫）
 *
 * 用法：HEADFUL=1 node scripts/probe-mobile-admin-preview.mjs
 *      MODEL=核桃 FIRST_COV=0.05
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const MODEL = process.env.MODEL || '';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const READY_COV = Number(process.env.FIRST_COV || 0.05);
const MAX_WAIT = Number(process.env.MAX_WAIT || 120_000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});
const page = await browser.newPage({ viewport: null });
const errs = [];
page.on('pageerror', (e) => errs.push('PE: ' + String(e).slice(0, 140)));

// ① 快速登录
await page.goto(`${BASE}/admin/login`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
await sleep(2000);
const loggedIn = await page.evaluate(() => {
  const btn = Array.from(document.querySelectorAll('button')).find((el) => (el.innerText || '').includes('快速登录'));
  if (btn) { btn.click(); return true; }
  return false;
});
need(loggedIn, '没找到「快速登录」按钮（后台可能已改版）');
await sleep(6000);

// ② 进入手机端管理
await page.goto(`${BASE}/admin/mobile`, { waitUntil: 'domcontentloaded', timeout: 180_000 });
await sleep(8000);
const pageInfo = await page.evaluate(() => ({
  rows: document.querySelectorAll('tbody tr').length,
  previews: Array.from(document.querySelectorAll('button')).filter((el) => /预览|preview/i.test((el.innerText || '').trim())).length,
  txt: (document.body.innerText || '').replace(/\s+/g, ' ').slice(0, 200),
}));
console.log(`后台手机端页：模型行 ${pageInfo.rows} · 预览按钮 ${pageInfo.previews}`);
need(pageInfo.previews > 0, '后台手机端页没有「预览」按钮');

// ③ 点开预览（若指定 MODEL 则点该行）
const clicked = await page.evaluate((model) => {
  const btns = Array.from(document.querySelectorAll('button')).filter((el) => /预览|preview/i.test((el.innerText || '').trim()));
  const pick = model
    ? btns.find((el) => ((el.closest('tr')?.innerText) || '').includes(model))
    : btns[0];
  if (!pick) return null;
  const row = pick.closest('tr');
  row?.scrollIntoView({ block: 'center' });
  pick.click();
  return ((row?.innerText) || '').replace(/\s+/g, ' ').slice(0, 60);
}, MODEL);
need(clicked != null, `没找到可预览的模型行${MODEL ? `（${MODEL}）` : ''}`);
console.log('预览模型:', clicked);

// ④ 等手机预览 iframe 出画（截图判据）
const tClick = Date.now();
let frame = null, readyMs = null, cov = 0;
const clipOf = async (el) => {
  const box = await el.boundingBox();
  return box ? { x: Math.max(0, Math.round(box.x)), y: Math.max(0, Math.round(box.y)), width: Math.max(8, Math.round(box.width)), height: Math.max(8, Math.round(box.height)) } : null;
};
const shotEl = async (el) => {
  const clip = await clipOf(el);
  if (!clip) return null;
  return decodePng(await page.screenshot({ type: 'png', clip }));
};
const covOf = async (el) => {
  const img = await shotEl(el);
  return img ? imageStats(img).coverage : 0;
};
const deadline = Date.now() + MAX_WAIT;
while (Date.now() < deadline) {
  await sleep(800);
  const f = page.frames().find((fr) => fr.url().includes('supersplat-viewer26'));
  if (!f) continue;
  frame = f;
  const el = await page.$('.phone-frame, iframe');
  if (!el) continue;
  cov = await covOf(el);
  if (cov > READY_COV) { readyMs = Date.now() - tClick; break; }
}
need(!!frame, '没有出现 viewer26 手机预览 iframe');

let route = null, cam = null, metrics = null, st = null;
if (frame && readyMs != null) {
  route = await frame.evaluate(() => window.__wbLodRoute ?? null).catch(() => null);
  cam = await frame.evaluate(() => (window.__wbCam ? window.__wbCam() : null)).catch(() => null);
  const el = await page.$('.phone-frame, iframe');
  // 稳定帧守卫（整页截图 + clip）
  let prev = null;
  for (let i = 0; i < 5; i += 1) {
    const img = await shotEl(el);
    if (!img) break;
    const s2 = imageStats(img);
    if (s2.coverage > 0.02 && s2.coverage < 0.95 && prev != null && Math.abs(s2.coverage - prev) < 0.01) { st = s2; break; }
    prev = s2.coverage;
    st = s2;
    await sleep(1200);
  }
  const fps = await frame.evaluate(async () => {
    const n = await new Promise((res) => {
      let k = 0; const t1 = performance.now();
      const tick = () => { k += 1; if (performance.now() - t1 < 2000) requestAnimationFrame(tick); else res(k / ((performance.now() - t1) / 1000)); };
      requestAnimationFrame(tick);
    });
    return n;
  }).catch(() => 0);
  metrics = { fps: +fps.toFixed(1), ...st };
  await page.screenshot({ path: resolve(OUT, `mobile-admin-preview-${Date.now()}.png`) });
}
await browser.close();

console.log(`渲染器路由: ${JSON.stringify(route)}`);
if (metrics) {
  console.log(`首帧可见 ${readyMs}ms · 画布 ${metrics.width}×${metrics.height} · fps≈${metrics.fps} · 亮度 ${metrics.luma} · 覆盖 ${(metrics.coverage * 100).toFixed(1)}% · 梯度 ${metrics.grad}`);
  if (cam) console.log(`手机预览位姿: ${JSON.stringify(cam)}`);
}
if (errs.length) console.log(`页面错误: ${errs.slice(0, 2).join(' | ')}`);

need(readyMs != null, `手机预览 ${MAX_WAIT}ms 内没出画（最后覆盖 ${(cov * 100).toFixed(1)}%）`);
need(metrics && metrics.coverage > 0.05, '手机预览画面覆盖不足');
need(!!route, 'iframe 内没有 __wbLodRoute');
if (route?.isLod && route?.renderer !== 'webgpu') {
  console.warn('⚠ LOD/流式内容在该入口走了 ' + route.renderer + '（notice=' + route.notice + '）');
  console.warn('  产品代码注释明确：LOD 必须走 WebGPU，否则渲染残缺但不报错。');
  console.warn('  后台手机预览硬编码 webgl=1（MobileManagementPage previewSrc），不适合验证流式 LOD 模型。');
}
need(errs.length === 0, `页面错误 ${errs.length} 条`);

writeFileSync(resolve(OUT, `mobile-admin-preview-${Date.now()}.json`), JSON.stringify({ model: clicked, route, cam, readyMs, metrics, errs, fails }, null, 2));

if (fails.length) {
  console.error(`\n✗ ${fails.length} 项：`);
  for (const x of fails) console.error('  -', x);
  process.exit(1);
}
console.log('\n✓ 后台手机预览通过：真实入口 + viewer26 引擎 + 出画');
