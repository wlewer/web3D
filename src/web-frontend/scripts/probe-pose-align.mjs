import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BASE = 'http://localhost:5173';
const SPZ = process.env.SPZ || '/vrlab-assets/euro-living/euro-d25-sh3.spz';
const BUNDLE = process.env.BUNDLE || '/vrlab-assets/euro-living/euro-d25s3-webgpu.bin';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const W = 960, H = 540;
const DEG = Math.PI / 180;

const b = await pw.chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu'] });

// ① 产品侧：读取引擎"真实"位姿（p/a/d）与场景盒
async function readProductPose() {
  const url = `${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(SPZ)}&noui=1&webgl=1&noanim=1`;
  const p = await b.newPage({ viewport: { width: W, height: H } });
  await p.goto(url, { waitUntil: 'domcontentloaded', timeout: 240_000 });
  const dl = Date.now() + 60_000;
  while (Date.now() < dl) {
    await sleep(700);
    const t = await p.screenshot({ type: 'png' }).catch(() => null);
    if (t && imageStats(decodePng(t)).coverage > 0.05) break;
  }
  await sleep(4000);
  const info = await p.evaluate(() => ({ cam: window.__wbCam?.() ?? null, bound: window.__wbSceneBoundLocal?.() ?? null }));
  const img = decodePng(await p.screenshot({ type: 'png' }));
  await p.close();
  return { info, img, st: imageStats(img) };
}

// ② 由 p/a/d 还原 eye 与 target（PlayCanvas：forward=(-sinYaw*cosPitch, sinPitch, -cosYaw*cosPitch)）
function eyeTargetFromPose(cam) {
  const [pitch, yaw] = [cam.a[0] * DEG, cam.a[1] * DEG];
  const f = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
  const d = cam.d;
  return { eye: cam.p, target: [cam.p[0] + f[0] * d, cam.p[1] + f[1] * d, cam.p[2] + f[2] * d] };
}

// ③ 我方：用产品同一 eye/target，扫 FOV 找最佳匹配（产品 fov 未暴露，用扫描代替）
async function shotOurs(cam, fov) {
  const p = await b.newPage({ viewport: { width: W, height: H } });
  await p.goto(`${BASE}/gpu-lab?bundle=${encodeURIComponent(BUNDLE)}&cam=${cam}&fov=${fov}&hud=0&drs=0&dpr=1&tm=aces&sharp=0.3${process.env.POST || ''}`,
    { waitUntil: 'domcontentloaded', timeout: 240_000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 240_000, polling: 300 }).catch(() => {});
  await sleep(9000);
  const img = decodePng(await p.screenshot({ type: 'png' }));
  await p.close();
  return img;
}

function psnrMad(A, B) {
  const w = Math.min(A.width, B.width), h = Math.min(A.height, B.height);
  const g = (img) => {
    const o2 = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const o = (y * img.width + x) * 4;
      o2[y * w + x] = (img.rgba[o] * 0.299 + img.rgba[o + 1] * 0.587 + img.rgba[o + 2] * 0.114) / 255;
    }
    return o2;
  };
  const a = g(A), bb = g(B);
  let mse = 0, mad = 0;
  for (let i = 0; i < a.length; i += 1) { const d = a[i] - bb[i]; mse += d * d; mad += Math.abs(d); }
  const n = a.length;
  return { psnr: +(mse > 1e-12 ? 10 * Math.log10(1 / (mse / n)) : 99).toFixed(2), mad: +(mad / n).toFixed(4) };
}

function corr(A, B) {
  const w = Math.min(A.width, B.width), h = Math.min(A.height, B.height);
  const g = (img) => {
    const o2 = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const o = (y * img.width + x) * 4;
      o2[y * w + x] = (img.rgba[o] * 0.299 + img.rgba[o + 1] * 0.587 + img.rgba[o + 2] * 0.114) / 255;
    }
    return o2;
  };
  const a = g(A), bb = g(B);
  let ma = 0, mb = 0;
  for (let i = 0; i < a.length; i += 1) { ma += a[i]; mb += bb[i]; }
  ma /= a.length; mb /= a.length;
  let cn = 0, va = 0, vb = 0;
  for (let i = 0; i < a.length; i += 1) { const x = a[i] - ma, y = bb[i] - mb; cn += x * y; va += x * x; vb += y * y; }
  return cn / Math.sqrt((va || 1) * (vb || 1));
}

const prod = await readProductPose();
console.log('产品 __wbCam:', JSON.stringify(prod.info.cam));
console.log('产品场景盒:', JSON.stringify(prod.info.bound?.center), 'halfExtents', JSON.stringify(prod.info.bound?.halfExtents));
console.log(`产品画面: 覆盖 ${(prod.st.coverage * 100).toFixed(1)}% · 亮度 ${prod.st.luma} · 梯度 ${prod.st.grad}`);

const { eye, target } = eyeTargetFromPose(prod.info.cam);
const cam = `${eye.map((v) => v.toFixed(4)).join(',')},${target.map((v) => v.toFixed(4)).join(',')}`;
console.log('换算机位:', cam, '（pivot 应≈场景盒中心）');

let best = { corr: -1 };
for (const fov of [45, 55, 60, 70, 80]) {
  const img = await shotOurs(cam, fov);
  const st = imageStats(img);
  const c = corr(img, prod.img);
  const q = psnrMad(img, prod.img);
  console.log(`我方 fov ${fov} → 覆盖 ${(st.coverage * 100).toFixed(1)}% · 相关 ${c.toFixed(4)} · PSNR ${q.psnr}dB · MAD ${q.mad}`);
  if (c > best.corr) best = { corr: +c.toFixed(4), fov, img, st };
}

await b.close();
writeFileSync(resolve(OUT, `pose-align-${Date.now()}.json`), JSON.stringify({ spz: SPZ, bundle: BUNDLE, productCam: prod.info.cam, productSt: prod.st, eye, target, best: { corr: best.corr, fov: best.fov, st: best.st } }, null, 2));
console.log(`\n最佳: fov ${best.fov} · 相关 ${best.corr}`);
console.log(best.corr > 0.8 ? '✓ 相机已对齐（同源同机位），可评估画质' : '⚠ 仍未对齐（可能 fov/朝向约定不同）');
