#!/usr/bin/env node
/**
 * 同源同相机对比（最终版）：同一 SPZ 文件 → 产品直读 / 我方 v3 bundle
 * ---------------------------------------------------------------------------
 * 背景：此前对比失败是因为两边加载的**不是同一份数据**（我方瓦片由另一条链生成且带翻转）。
 * 本探针用 `splat-transform` 把产品实际加载的 `euro-d25-sh3.spz` 转成 PLY → 生成 v3 bundle，
 * 于是两侧**同一 750k 高斯**；相机由 bundle 头部 bbox 自动推出，两侧完全一致。
 *
 * 用法：HEADFUL=1 node scripts/probe-same-source-compare.mjs
 */
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const SPZ = process.env.SPZ || '/vrlab-assets/euro-living/euro-d25-sh3.spz';
const BUNDLE = process.env.BUNDLE || '/vrlab-assets/euro-living/euro-d25s3-webgpu.bin';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const HEADFUL = process.env.HEADFUL === '1';
const W = 960, H = 540;
const FOV = Number(process.env.FOV || 60);

// ① 读 v3 bundle 头部 bbox（magic 'VGS3', count@4, stride@8, shdeg@12, bbox 6×f32@16）
const buf = readFileSync(resolve('public', BUNDLE.replace(/^\//, '')));
const magic = buf.toString('ascii', 0, 4);
const count = buf.readUInt32LE(4);
const bmin = [buf.readFloatLE(16), buf.readFloatLE(20), buf.readFloatLE(24)];
const bmax = [buf.readFloatLE(28), buf.readFloatLE(32), buf.readFloatLE(36)];
const center = [0, 1, 2].map((i) => (bmin[i] + bmax[i]) / 2);
const radius = Math.max(...[0, 1, 2].map((i) => (bmax[i] - bmin[i]) / 2), 0.01);
const eye = [center[0], center[1], center[2] + radius * 2.4];
const cam = `${eye.map((v) => v.toFixed(4)).join(',')},${center.map((v) => v.toFixed(4)).join(',')}`;

console.log(`bundle: magic=${magic} count=${count.toLocaleString()} bbox min ${bmin.map((v) => v.toFixed(2))} max ${bmax.map((v) => v.toFixed(2))}`);
console.log(`自动机位: eye ${eye.map((v) => v.toFixed(2))} → target ${center.map((v) => v.toFixed(2))} · r=${radius.toFixed(2)}`);

const browser = await pw.chromium.launch({
  channel: 'chrome',
  headless: !HEADFUL,
  args: HEADFUL ? ['--start-maximized', '--enable-unsafe-webgpu'] : ['--enable-unsafe-swiftshader', '--enable-unsafe-webgpu'],
});

async function shotOurs(extra = '') {
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto(`${BASE}/gpu-lab?bundle=${encodeURIComponent(BUNDLE)}&cam=${cam}&fov=${FOV}&hud=0&drs=0&dpr=1&tm=aces&sharp=0.3${extra}`,
    { waitUntil: 'domcontentloaded', timeout: 240_000 });
  await page.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 240_000, polling: 300 }).catch(() => {});
  await new Promise((r) => setTimeout(r, 10_000));
  const st = await page.evaluate(async () => (window.__splatCountPixels ? await window.__splatCountPixels(4) : null)).catch(() => null);
  const b2 = await page.screenshot({ type: 'png' });
  await page.close();
  return { img: decodePng(b2), st };
}

async function shotProduct(angles) {
  const camera = JSON.stringify({ position: eye, angles, fov: FOV });
  const url = `${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(SPZ)}&noui=1&webgl=1&noanim=1&camera=${encodeURIComponent(camera)}`;
  const page = await browser.newPage({ viewport: { width: W, height: H } });
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 240_000 });
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 800));
    const b2 = await page.screenshot({ type: 'png' }).catch(() => null);
    if (b2 && imageStats(decodePng(b2)).coverage > 0.05) break;
  }
  await new Promise((r) => setTimeout(r, 5000));
  const pose = await page.evaluate(() => ({ cam: window.__wbCam?.() ?? null, bound: window.__wbSceneBoundLocal?.() ?? null })).catch(() => null);
  console.log('产品实际位姿:', JSON.stringify(pose?.cam), '· 场景盒:', JSON.stringify(pose?.bound?.center));
  const b2 = await page.screenshot({ type: 'png' });
  await page.close();
  return decodePng(b2);
}

function cmp(A, B, mode = '') {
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
  let mse = 0, ma = 0, mb = 0;
  for (let i = 0; i < a.length; i += 1) { const d = a[i] - bb[i]; mse += d * d; ma += a[i]; mb += bb[i]; }
  const n = a.length; ma /= n; mb /= n;
  let cn = 0, va = 0, vb = 0;
  for (let i = 0; i < n; i += 1) { const x = a[i] - ma, y = bb[i] - mb; cn += x * y; va += x * x; vb += y * y; }
  const psnr = mse > 1e-12 ? 10 * Math.log10(1 / (mse / n)) : 99;
  return { psnr: +psnr.toFixed(2), corr: +(cn / Math.sqrt((va || 1) * (vb || 1))).toFixed(4) };
}

const ours = await shotOurs();
const oursSt = imageStats(ours.img);
console.log(`我方 v3 bundle : 亮度 ${oursSt.luma} · 覆盖 ${(oursSt.coverage * 100).toFixed(1)}% · 梯度 ${oursSt.grad} · 高斯 ${ours.st ? ours.st.drawn : '?'}`);

const prod = await shotProduct([0, 0, 0]);
const prodSt = imageStats(prod);
console.log(`产品 同 SPZ    : 亮度 ${prodSt.luma} · 覆盖 ${(prodSt.coverage * 100).toFixed(1)}% · 梯度 ${prodSt.grad}`);

const r0 = cmp(ours.img, prod, '');
const rV = cmp(ours.img, prod, 'V');
const rH = cmp(ours.img, prod, 'H');
const rHV = cmp(ours.img, prod, 'HV');
console.log(`一致性: none ${r0.psnr}dB/${r0.corr} · V ${rV.psnr}dB/${rV.corr} · H ${rH.psnr}dB/${rH.corr} · HV ${rHV.psnr}dB/${rHV.corr}`);

await browser.close();
const best = [r0, rV, rH, rHV].sort((a, b) => b.corr - a.corr)[0];
writeFileSync(resolve(OUT, `same-source-${Date.now()}.json`), JSON.stringify({ spz: SPZ, bundle: BUNDLE, cam, count, bbox: { bmin, bmax }, oursSt, prodSt, r0, rV, rH, rHV }, null, 2));
console.log(best.corr > 0.8 ? `\n✓ 同源对比成立（最佳相关 ${best.corr}），可据此评估画质` : `\n⚠ 最佳相关仅 ${best.corr}，仍需检查朝向/坐标系`);
