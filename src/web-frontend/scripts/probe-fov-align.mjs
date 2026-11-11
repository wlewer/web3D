import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BUNDLE = '/vrlab-assets/euro-living/euro-d25s3-webgpu.bin';
const SPZ = '/vrlab-assets/euro-living/euro-d25-sh3.spz';
const buf = readFileSync('public' + BUNDLE);
const bmin = [buf.readFloatLE(16), buf.readFloatLE(20), buf.readFloatLE(24)];
const bmax = [buf.readFloatLE(28), buf.readFloatLE(32), buf.readFloatLE(36)];
const center = [0, 1, 2].map((i) => (bmin[i] + bmax[i]) / 2);
const radius = Math.max(...[0, 1, 2].map((i) => (bmax[i] - bmin[i]) / 2));
const W = 960, H = 540;

const b = await pw.chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu'] });

async function shotOurs(fov, distFactor) {
  const eye = [center[0], center[1], center[2] + radius * distFactor];
  const cam = `${eye.map((v) => v.toFixed(4)).join(',')},${center.map((v) => v.toFixed(4)).join(',')}`;
  const p = await b.newPage({ viewport: { width: W, height: H } });
  await p.goto(`http://localhost:5173/gpu-lab?bundle=${encodeURIComponent(BUNDLE)}&cam=${cam}&fov=${fov}&hud=0&drs=0&dpr=1&tm=aces&sharp=0.3`,
    { waitUntil: 'domcontentloaded', timeout: 240_000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 240_000, polling: 300 }).catch(() => {});
  await sleep(9000);
  const im = decodePng(await p.screenshot({ type: 'png' }));
  await p.close();
  return im;
}

async function shotProd(fov) {
  const eye = [center[0], center[1], center[2] + radius * 2.4];
  const camera = JSON.stringify({ position: eye, angles: [0, 0, 0], fov });
  const p = await b.newPage({ viewport: { width: W, height: H } });
  await p.goto(`http://localhost:5173/app/supersplat-viewer26/index.html?content=${encodeURIComponent(SPZ)}&noui=1&webgl=1&camera=${encodeURIComponent(camera)}`,
    { waitUntil: 'domcontentloaded', timeout: 240_000 });
  const dl = Date.now() + 60_000;
  while (Date.now() < dl) {
    await sleep(800);
    const t = await p.screenshot({ type: 'png' }).catch(() => null);
    if (t && imageStats(decodePng(t)).coverage > 0.05) break;
  }
  await sleep(4000);
  const im = decodePng(await p.screenshot({ type: 'png' }));
  await p.close();
  return im;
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

// 我方：同一机位、几个距离倍数（模拟 FOV 等价缩放）
const oursByDist = {};
for (const f of [1.6, 2.0, 2.4]) {
  const im = await shotOurs(60, f);
  oursByDist[f] = { im, st: imageStats(im) };
  console.log(`我方 dist=2.4*${f} → 覆盖 ${(oursByDist[f].st.coverage * 100).toFixed(1)}%`);
}

let best = { corr: -1 };
for (const fov of [40, 50, 60, 75, 90]) {
  const im = await shotProd(fov);
  const st = imageStats(im);
  for (const f of [1.6, 2.0, 2.4]) {
    const c = corr(oursByDist[f].im, im);
    if (c > best.corr) best = { corr: +c.toFixed(4), fov, dist: f };
    console.log(`产品 fov ${String(fov).padStart(3)} (覆盖 ${(st.coverage * 100).toFixed(1)}%) vs 我方 dist×${f} → 相关 ${c.toFixed(4)}`);
  }
}
console.log('\n最佳:', JSON.stringify(best));
await b.close();
