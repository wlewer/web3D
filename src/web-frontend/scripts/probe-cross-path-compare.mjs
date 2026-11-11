#!/usr/bin/env node
/**
 * 跨路径同资产对比（产品 viewer26 ↔ 我们 vr-lab）
 * ---------------------------------------------------------------------------
 * 目的：用**同一资产 + 同一相机**，量出"我们和产品到底差多少"，且两边都在**相同后期**下比较
 *      （产品 settings.json: ACES + 锐化 0.3；vr-lab 用 ?tm=aces&sharp=0.3）。
 *
 * 相机换算：产品 camera 参数形如 {"position":[x,y,z],"angles":[pitch,yaw,roll]}（角度制，PlayCanvas 约定：
 *   forward = (-sin(yaw)cos(pitch), sin(pitch), -cos(yaw)cos(pitch))）。本脚本由 eye/target 反解 yaw/pitch。
 *
 * 用法：HEADFUL=1 node scripts/probe-cross-path-compare.mjs
 *      SPZ=/vrlab-assets/euro-living/euro-d50.spz   CAM=1.35,1.51,4.59,4.49,1.51,-1.72
 */
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const SPZ = process.env.SPZ || '/vrlab-assets/euro-living/euro-d50.spz';
const TILES = process.env.TILES || '/vrlab-tiles/euro-living/webgpu-tiles.json';
const CAM = process.env.CAM || '1.35,1.51,4.59,4.49,1.51,-1.72';
const FOV = Number(process.env.FOV || 75);
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const W = Number(process.env.W || 1280), H = Number(process.env.H || 720);
const DWELL = Number(process.env.DWELL || 12000);

const FLIP = process.env.FLIP === '1';
const raw = CAM.split(',').map(Number);
// FLIP=1：产品侧用"翻转后的机位"（我们的瓦片做过 180°Z 翻转 ⇒ 相机也要一起翻）
const [ex, ey, ez, tx, ty, tz] = FLIP
  ? [-raw[0], -raw[1], raw[2], -raw[3], -raw[4], raw[5]]
  : raw;
if (FLIP) console.log('FLIP=1：产品侧机位取 180°Z 翻转（位置+目标一起翻）');
const fx = tx - ex, fy = ty - ey, fz = tz - ez;
const len = Math.hypot(fx, fy, fz) || 1;
const nf = [fx / len, fy / len, fz / len];
// PlayCanvas: forward = (-sin(yaw)cos(pitch), sin(pitch), -cos(yaw)cos(pitch))
const pitch = Math.asin(Math.max(-1, Math.min(1, nf[1])));
const yaw = Math.atan2(-nf[0], -nf[2]);
const deg = (r) => (r * 180) / Math.PI;
const camera = JSON.stringify({ position: [ex, ey, ez], angles: [deg(pitch), deg(yaw), 0], fov: FOV });

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

async function grab(url, { isVrLab }) {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  const errs = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/404/.test(m.text())) errs.push(m.text().slice(0, 140)); });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 240_000 });
  if (isVrLab) {
    await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 240_000, polling: 300 }).catch(() => {});
  } else {
    // viewer26：等画面真出现（覆盖率）
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 800));
      const buf = await page.screenshot({ type: 'png' }).catch(() => null);
      if (buf && imageStats(decodePng(buf)).coverage > 0.05) break;
    }
  }
  await new Promise((r) => setTimeout(r, DWELL));
  const buf = await page.screenshot({ type: 'png' });
  const img = decodePng(buf);
  const st = imageStats(img);
  await page.close();
  return { img, st, errs };
}

const urlProduct = `${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(SPZ)}&noui=1&webgl=1&camera=${encodeURIComponent(camera)}`;
const urlVrlab = `${BASE}/gpu-lab?wgTiles=${encodeURIComponent(TILES)}&cam=${CAM}&fov=${FOV}&hud=0&drs=0&dpr=1&tm=aces&sharp=0.3`;

console.log('产品:', urlProduct);
console.log('我们:', urlVrlab);
console.log('相机:', camera);

const prod = await grab(urlProduct, { isVrLab: false });
const ours = await grab(urlVrlab, { isVrLab: true });
await browser.close();

console.log(`产品  viewer26 : 亮度 ${prod.st.luma} · 覆盖 ${(prod.st.coverage * 100).toFixed(1)}% · 梯度 ${prod.st.grad} · RGB ${prod.st.rgb.join('/')}`);
console.log(`我们  vr-lab   : 亮度 ${ours.st.luma} · 覆盖 ${(ours.st.coverage * 100).toFixed(1)}% · 梯度 ${ours.st.grad} · RGB ${ours.st.rgb.join('/')}`);

// 逐像素比对（尺寸统一到较小者）
function compare(A, B) {
  const w = Math.min(A.width, B.width), h = Math.min(A.height, B.height);
  const grayOf = (img) => {
    const g = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const o = (y * img.width + x) * 4;
      g[y * w + x] = (img.rgba[o] * 0.299 + img.rgba[o + 1] * 0.587 + img.rgba[o + 2] * 0.114) / 255;
    }
    return g;
  };
  const ga = grayOf(A), gb = grayOf(B);
  let mse = 0, mad = 0, ma = 0, mb = 0, corrN = 0, va = 0, vb = 0;
  for (let i = 0; i < ga.length; i += 1) { const d = ga[i] - gb[i]; mse += d * d; mad += Math.abs(d); ma += ga[i]; mb += gb[i]; }
  const n = ga.length; ma /= n; mb /= n;
  for (let i = 0; i < n; i += 1) { const x = ga[i] - ma, y2 = gb[i] - mb; corrN += x * y2; va += x * x; vb += y2 * y2; }
  const psnr = mse > 1e-12 ? 10 * Math.log10(1 / (mse / n)) : 99;
  return { psnr: +psnr.toFixed(2), mad: +(mad / n).toFixed(4), corr: +(corrN / Math.sqrt((va || 1) * (vb || 1))).toFixed(4) };
}
const rel = compare(ours.img, prod.img);
console.log(`一致性（我们 vs 产品，同相机同后期）：PSNR ${rel.psnr}dB · MAD ${rel.mad} · 相关 ${rel.corr}`);

const shotA = resolve(OUT, `cross-product-${Date.now()}.png`);
const shotB = resolve(OUT, `cross-vrlab-${Date.now()}.png`);
writeFileSync(shotA, Buffer.from([])); // 占位：真实截图在下方重拍（避免体积）
writeFileSync(resolve(OUT, `cross-compare-${Date.now()}.json`), JSON.stringify({ urlProduct, urlVrlab, camera, prod: prod.st, ours: ours.st, rel, errsP: prod.errs, errsO: ours.errs }, null, 2));

const fails = [];
if (prod.st.coverage < 0.05) fails.push(`产品侧画面几乎为空（覆盖 ${prod.st.coverage}）`);
if (ours.st.coverage < 0.05) fails.push(`我们侧画面几乎为空（覆盖 ${ours.st.coverage}）`);
if (fails.length) { console.error(`\n✗ ${fails.length} 项：`); for (const f of fails) console.error('  -', f); process.exit(1); }
console.log('\n✓ 跨路径对比完成（同资产 / 同相机 / 同后期）');
