#!/usr/bin/env node
/**
 * 瓦片画质门禁（SSIM/PSNR，M1 新增，2026-11-28）
 * ---------------------------------------------------------------------------
 * 补的缺口：此前只有"像素差异百分比"，不是 SSIM，进不了 CI；
 * 方案要求"同渲染器、瓦片 vs 全量，SSIM ≥0.985、接缝带 ≥0.99"。
 *
 * 做法（严格同机位）：
 *   ① 打开 vr-lab（Spark 后端 + 瓦片），`?orbit=0` 关自动环绕 → 确定性默认取景
 *   ② 等就绪 + 稳定 → 截图 A（按需）
 *   ③ 同页切到全量（stream=0）→ 等稳定 → 截图 B
 *   ④ 画布区（排除 HUD/顶栏）算 SSIM / PSNR，并分带（中心 / 左右边缘）
 *   ⑤ 断言：SSIM ≥ 阈值（默认 0.98），中心 ≥ 0.96，边缘 ≥ 0.95，且带宽比 ≤ 30%
 *
 * 用法：HEADFUL=1 node scripts/verify-tiles-quality.mjs
 *      TILES=/app/_vrlab-verify/qiannian/tiles-manifest.json SSIM_MIN=0.98
 *
 * 说明：阈值默认 0.98 是"当前实测基线 0.9814 之下一点"的看门线；
 *   方案目标 0.985 需要 M3 调档位/驻留后达成，届时把 SSIM_MIN 提到 0.985。
 */
import { createRequire } from 'node:module';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng } from './lib/png.mjs';
import { toGray, crop, ssim, psnr } from './lib/ssim.mjs';
import { fixtureUrl } from './lib/fixtures.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const TILES = process.env.TILES || fixtureUrl('spark');
const SSIM_MIN = Number(process.env.SSIM_MIN || 0.985);   // 方案目标；2026-11-28 起默认达 0.993
const CENTER_MIN = Number(process.env.CENTER_MIN || 0.98);
const EDGE_MIN = Number(process.env.EDGE_MIN || 0.99);
const BYTES_RATIO_MAX = Number(process.env.BYTES_RATIO_MAX || 0.3);
const BUDGET = process.env.BUDGET || '';   // 可覆盖瓦片全局预算（百万高斯）
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const fails = [];
const need = (c, m) => { if (!c) fails.push(m); };

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: ['--enable-unsafe-webgpu'],
});
const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 1 });

async function capture(stream) {
  const page = await context.newPage();
  const errs = [];
  page.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
  let bytes = 0, files = 0;
  page.on('response', async (r) => {
    if (!/\.spz(\?|$)/.test(r.url())) return;
    files += 1;
    try { bytes += (await r.body()).length; } catch { /* ignore */ }
  });
  // ★ auto=0：画质测量必须固定档位，否则闭环调度会按帧时间降档（实测会把 SSIM 拉低到不达标）
  const url = `${BASE}/vr-lab?tiles=${encodeURIComponent(TILES)}&hud=1&orbit=0&auto=0&stream=${stream}${BUDGET ? `&budget=${BUDGET}` : ''}`;
  const t0 = Date.now();
  let readyMs = null;
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 240_000 }).catch(() => {});
  for (let i = 0; i < 200; i += 1) {
    await sleep(600);
    const text = await page.evaluate(() => document.body.innerText).catch(() => '');
    if (/就绪\s*·/.test(text)) { readyMs = Date.now() - t0; break; }
  }
  // ★ 等待流式收敛（不是固定 sleep）：无"待 N"且参与高斯连续 3 次波动 <1%
  let prevSplats = -1, stable = 0;
  for (let i = 0; i < 60; i += 1) {
    await sleep(700);
    const text = await page.evaluate(() => document.body.innerText).catch(() => '');
    const pending = (text.match(/待\s*(\d+)/) || [])[1];
    const splats = Number(((text.match(/参与高斯[^\d]*([\d,]+)/) || [])[1] || '0').replace(/,/g, ''));
    const noPending = pending === undefined || Number(pending) === 0;
    if (noPending && splats > 0 && Math.abs(splats - prevSplats) / splats < 0.01) stable += 1;
    else stable = 0;
    prevSplats = splats;
    if (stable >= 3) break;
  }
  await sleep(1500);
  const fps = await page.evaluate(() => new Promise((res) => {
    let n = 0; const t = performance.now();
    const tick = () => { n += 1; if (performance.now() - t < 2500) requestAnimationFrame(tick); else res(Math.round(n / ((performance.now() - t) / 1000))); };
    requestAnimationFrame(tick);
  })).catch(() => 0);
  const shot = await page.screenshot({ path: resolve(OUT, `tiles-quality-${stream ? 'on' : 'off'}.png`), type: 'png' });
  const hud = await page.evaluate(() => (document.body.innerText || '').replace(/\s+/g, ' ')).catch(() => '');
  const grab = (re) => (hud.match(re) || [''])[0].replace(/[i]/g, '').replace(/\s+/g, '');
  await page.close();
  return { img: decodePng(shot), bytes, files, readyMs, fps, errs, hud, line: grab(/就绪\s*·\s*\d+\s*瓦片\s*·\s*[\d,]+\s*高斯/) };
}

const on = await capture(1);
const off = await capture(0);
await browser.close();

// ── 画布区：排除左侧 HUD（约 320px）与顶栏（约 90px）、底部状态栏（40px）
const W = on.img.width, H = on.img.height;
const region = { x0: 340, y0: 100, x1: W - 20, y1: H - 50 };
const A = crop(toGray(on.img), region.x0, region.y0, region.x1, region.y1);
const B = crop(toGray(off.img), region.x0, region.y0, region.x1, region.y1);
// ★ 遮罩：右上角 HUD 面板（文字/数字逐帧变化，不遮会污染边缘带 SSIM，实测抖动 0.948–0.990）
function maskHud(img) {
  const { g, W } = img;
  const x0 = Math.max(0, W - 220), y0 = 0, x1 = W, y1 = Math.min(img.H, 200);
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) g[y * W + x] = 0.5;
  return img;
}
maskHud(A); maskHud(B);
const sAll = ssim(A, B, 8);
const sCenter = ssim(crop(A, Math.floor(A.W * 0.2), Math.floor(A.H * 0.2), Math.floor(A.W * 0.8), Math.floor(A.H * 0.8)),
                     crop(B, Math.floor(B.W * 0.2), Math.floor(B.H * 0.2), Math.floor(B.W * 0.8), Math.floor(B.H * 0.8)), 8);
const sLeft = ssim(crop(A, 0, 0, Math.floor(A.W * 0.2), A.H), crop(B, 0, 0, Math.floor(B.W * 0.2), B.H), 8);
const sRight = ssim(crop(A, Math.floor(A.W * 0.8), 0, A.W, A.H), crop(B, Math.floor(B.W * 0.8), 0, B.W, B.H), 8);
const p = psnr(A, B);

const bytesRatio = off.bytes > 0 ? on.bytes / off.bytes : 1;
console.log(`按需：${on.line} · ${on.files} 文件/${(on.bytes / 1048576).toFixed(1)}MB · fps ${on.fps} · 就绪 ${on.readyMs}ms`);
console.log(`全量：${off.line} · ${off.files} 文件/${(off.bytes / 1048576).toFixed(1)}MB · fps ${off.fps}`);
console.log(`SSIM=${sAll.toFixed(4)}（目标 ≥${SSIM_MIN}）· 中心 ${sCenter.toFixed(4)}（≥${CENTER_MIN}）· 左 ${sLeft.toFixed(4)} · 右 ${sRight.toFixed(4)} · PSNR ${p.toFixed(2)}dB`);
console.log(`带宽比 ${(bytesRatio * 100).toFixed(1)}%（目标 ≤${(BYTES_RATIO_MAX * 100).toFixed(0)}%）`);

need(on.errs.length === 0, `按需路径有 ${on.errs.length} 个页面错误：${on.errs[0] || ''}`);
need(off.errs.length === 0, `全量路径有 ${off.errs.length} 个页面错误：${off.errs[0] || ''}`);
need(on.bytes > 0 && off.bytes > 0, '没有观察到瓦片请求（夹具或路径不对）');
need(sAll >= SSIM_MIN, `画质 SSIM ${sAll.toFixed(4)} < ${SSIM_MIN}`);
need(sCenter >= CENTER_MIN, `中心 SSIM ${sCenter.toFixed(4)} < ${CENTER_MIN}`);
need(Math.min(sLeft, sRight) >= EDGE_MIN, `边缘 SSIM ${Math.min(sLeft, sRight).toFixed(4)} < ${EDGE_MIN}`);
need(bytesRatio <= BYTES_RATIO_MAX, `带宽比 ${(bytesRatio * 100).toFixed(1)}% > ${(BYTES_RATIO_MAX * 100).toFixed(0)}%`);
need(on.fps >= 30, `按需 fps ${on.fps} < 30`);

if (fails.length) {
  console.log('\n✗ 未通过：');
  fails.forEach((f) => console.log('  - ' + f));
  process.exit(1);
}
console.log('\n✓ 瓦片画质门禁通过：同机位 SSIM ≥ 阈值，带宽显著低于全量');
