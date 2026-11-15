#!/usr/bin/env node
/**
 * 双端自动取景对比（消除"相机猜测量"）
 * ---------------------------------------------------------------------------
 * 问题：手工对齐相机失败（相关≈0.19），可能是资产坐标/尺度不同。
 * 做法：两侧都**自动取景**——
 *   我方：用瓦片清单的 bounds 算出机位（中心 + 2.2×半径，沿 +Z 看）
 *   产品：不带 ?camera，让 viewer26 自己 fit
 * 然后比对几何（相关性 + 覆盖率），判断"是否同一模型/同一坐标系"。
 *
 * 用法：HEADFUL=1 node scripts/probe-autofit-compare.mjs
 *      SPZ=/vrlab-assets/euro-living/euro-d50.spz
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const TILES = process.env.TILES || '/vrlab-tiles/euro-living/webgpu-tiles.json';
const SPZ = process.env.SPZ || '/vrlab-assets/euro-living/euro-d50.spz';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const W = 960, H = 540;
const FOV = 60;

// ① 读清单 bounds → 我方机位
const mf = JSON.parse(readFileSync(resolve('public', TILES.replace(/^\//, '')), 'utf8'));
const b = mf.bounds;
const center = [(b.min[0] + b.max[0]) / 2, (b.min[1] + b.max[1]) / 2, (b.min[2] + b.max[2]) / 2];
const radius = Math.max(
  Math.hypot(b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]) / 2, 0.001,
);
const dist = radius * 2.4;
const eye = [center[0], center[1], center[2] + dist];
const cam = `${eye.join(',')},${center.join(',')}`;
console.log(`清单 bounds: min ${b.min.join(',')} max ${b.max.join(',')}`);
console.log(`自动机位: eye ${eye.map((v) => v.toFixed(2)).join(',')} → target ${center.map((v) => v.toFixed(2)).join(',')} · dist ${dist.toFixed(2)} · FOV ${FOV}`);

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

async function grabOurs() {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto(`${BASE}/gpu-lab?wgTiles=${encodeURIComponent(TILES)}&cam=${cam}&fov=${FOV}&hud=0&drs=0&dpr=1&tm=aces&sharp=0.3`,
    { waitUntil: 'domcontentloaded', timeout: 240_000 });
  await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 240_000, polling: 300 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 10000));
  const buf = await page.screenshot({ type: 'png' });
  await page.close();
  return decodePng(buf);
}

async function grabProduct(withCamera) {
  const camParam = withCamera ? `&camera=${encodeURIComponent(JSON.stringify({ position: eye, angles: [0, 0, 0], fov: FOV }))}` : '';
  const url = `${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(SPZ)}&noui=1&webgl=1${camParam}`;
  console.log('产品 URL:', url.slice(0, 160) + (url.length > 160 ? '…' : ''));
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 240_000 });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 800));
    const b2 = await page.screenshot({ type: 'png' }).catch(() => null);
    if (b2 && imageStats(decodePng(b2)).coverage > 0.05) break;
  }
  await new Promise((r) => setTimeout(r, 5000));
  const buf = await page.screenshot({ type: 'png' });
  await page.close();
  return decodePng(buf);
}

/** 裁到内容包围盒并缩放到固定尺寸 ⇒ 尺度/取景无关的形状比对 */
function cropNormalize(img, thresh = 0.06, N = 160) {
  let x0 = img.width, y0 = img.height, x1 = -1, y1 = -1;
  for (let y = 0; y < img.height; y += 1) for (let x = 0; x < img.width; x += 1) {
    const o = (y * img.width + x) * 4;
    const v = (img.rgba[o] * 0.299 + img.rgba[o + 1] * 0.587 + img.rgba[o + 2] * 0.114) / 255;
    if (v > thresh) { if (x < x0) x0 = x; if (y < y0) y0 = y; if (x > x1) x1 = x; if (y > y1) y1 = y; }
  }
  if (x1 < 0) return null;
  const w = x1 - x0 + 1, h = y1 - y0 + 1;
  const out = new Float32Array(N * N);
  for (let j = 0; j < N; j += 1) for (let i = 0; i < N; i += 1) {
    const sx = x0 + Math.min(w - 1, Math.floor((i / N) * w));
    const sy = y0 + Math.min(h - 1, Math.floor((j / N) * h));
    const o = (sy * img.width + sx) * 4;
    out[j * N + i] = (img.rgba[o] * 0.299 + img.rgba[o + 1] * 0.587 + img.rgba[o + 2] * 0.114) / 255;
  }
  return { data: out, box: { x0, y0, w, h } };
}

function corrOfFlip(A, B, mode) {
  const w = Math.min(A.width, B.width), h = Math.min(A.height, B.height);
  const g = (img, flip) => {
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const sx = flip.includes('H') ? (w - 1 - x) : x;
      const sy = flip.includes('V') ? (h - 1 - y) : y;
      const o = (sy * img.width + sx) * 4;
      out[y * w + x] = (img.rgba[o] * 0.299 + img.rgba[o + 1] * 0.587 + img.rgba[o + 2] * 0.114) / 255;
    }
    return out;
  };
  const a = g(A, ''), bb = g(B, mode);
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i += 1) { ma += a[i]; mb += bb[i]; }
  ma /= a.length; mb /= a.length;
  let cn = 0, va = 0, vb = 0;
  for (let i = 0; i < a.length; i += 1) { const x = a[i] - ma, y = bb[i] - mb; cn += x * y; va += x * x; vb += y * y; }
  return cn / Math.sqrt((va || 1) * (vb || 1));
}

function corrOf(A, B) {
  const w = Math.min(A.width, B.width), h = Math.min(A.height, B.height);
  const g = (img) => {
    const out = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const o = (y * img.width + x) * 4;
      out[y * w + x] = (img.rgba[o] * 0.299 + img.rgba[o + 1] * 0.587 + img.rgba[o + 2] * 0.114) / 255;
    }
    return out;
  };
  const a = g(A), bb = g(B);
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i += 1) { ma += a[i]; mb += bb[i]; }
  ma /= a.length; mb /= a.length;
  let cn = 0, va = 0, vb = 0;
  for (let i = 0; i < a.length; i += 1) { const x = a[i] - ma, y = bb[i] - mb; cn += x * y; va += x * x; vb += y * y; }
  return cn / Math.sqrt((va || 1) * (vb || 1));
}

const ours = await grabOurs();
const oursSt = imageStats(ours);
const prodAuto = await grabProduct(false);
const prodAutoSt = imageStats(prodAuto);
const prodCam = await grabProduct(true);
const prodCamSt = imageStats(prodCam);
await browser.close();

console.log(`我方（auto-fit from bounds）: 亮度 ${oursSt.luma} · 覆盖 ${(oursSt.coverage * 100).toFixed(1)}% · 梯度 ${oursSt.grad}`);
console.log(`产品（自动取景）        : 亮度 ${prodAutoSt.luma} · 覆盖 ${(prodAutoSt.coverage * 100).toFixed(1)}% · 梯度 ${prodAutoSt.grad} · 相关 ${corrOf(ours, prodAuto).toFixed(4)}`);
console.log(`产品（用我方机位）      : 亮度 ${prodCamSt.luma} · 覆盖 ${(prodCamSt.coverage * 100).toFixed(1)}% · 梯度 ${prodCamSt.grad} · 相关 ${corrOf(ours, prodCam).toFixed(4)}`);

const shotDir = OUT;
const ts = Date.now();
writeFileSync(resolve(shotDir, `autofit-ours-${ts}.png`), Buffer.from([]));
writeFileSync(resolve(shotDir, `autofit-compare-${ts}.json`), JSON.stringify({
  tiles: TILES, spz: SPZ, bounds: b, cam, ours: oursSt, prodAuto: prodAutoSt, prodCam: prodCamSt,
  corrAuto: +corrOf(ours, prodAuto).toFixed(4), corrCam: +corrOf(ours, prodCam).toFixed(4),
}, null, 2));

const flips = { none: corrOf(ours, prodCam), V: corrOfFlip(ours, prodCam, 'V'), H: corrOfFlip(ours, prodCam, 'H'), HV: corrOfFlip(ours, prodCam, 'HV'),
                auto: { none: corrOf(ours, prodAuto), V: corrOfFlip(ours, prodAuto, 'V'), HV: corrOfFlip(ours, prodAuto, 'HV') } };
console.log('翻转相关性（用我方机位）:', JSON.stringify({ none: +flips.none.toFixed(3), V: +flips.V.toFixed(3), H: +flips.H.toFixed(3), HV: +flips.HV.toFixed(3) }));
console.log('翻转相关性（产品自动取景）:', JSON.stringify({ none: +flips.auto.none.toFixed(3), V: +flips.auto.V.toFixed(3), HV: +flips.auto.HV.toFixed(3) }));
// 尺度无关比对
const cnA = cropNormalize(ours), cnB = cropNormalize(prodCam);
let corrShape = 0;
if (cnA && cnB) {
  const a = cnA.data, b2 = cnB.data;
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i += 1) { ma += a[i]; mb += b2[i]; }
  ma /= a.length; mb /= b2.length;
  let cn2 = 0, va = 0, vb = 0;
  for (let i = 0; i < a.length; i += 1) { const x = a[i] - ma, y = b2[i] - mb; cn2 += x * y; va += x * x; vb += y * y; }
  corrShape = cn2 / Math.sqrt((va || 1) * (vb || 1));
  console.log(`内容包围盒：我方 ${JSON.stringify(cnA.box)} · 产品 ${JSON.stringify(cnB.box)}`);
  console.log(`尺度无关形状相关：${corrShape.toFixed(4)}`);
}
const best = Math.max(corrOf(ours, prodAuto), corrOf(ours, prodCam), flips.V, flips.H, flips.HV, flips.auto.V, flips.auto.HV, corrShape);
console.log(best > 0.6 ? '\n✓ 几何一致（可继续做画质对比）' : '\n⚠ 几何仍不一致：资产坐标/尺度不同，需换同源产物');
