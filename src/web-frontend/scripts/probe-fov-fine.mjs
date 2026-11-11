import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BASE = 'http://localhost:5173';
const SPZ = process.env.SPZ || '/vrlab-assets/euro-living/euro-d25-sh3.spz';
const BUNDLE = process.env.BUNDLE || '/vrlab-assets/euro-living/euro-d25s3-webgpu.bin';
const POST = process.env.POST ?? '&tm=aces&sharp=0.3&vig=0.15&bloom=0.2';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const W = 960, H = 540;
const DEG = Math.PI / 180;

const b = await pw.chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu'] });

// 产品：读真实位姿 + 截图
const urlP = `${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(SPZ)}&noui=1&webgl=1&noanim=1`;
const pp = await b.newPage({ viewport: { width: W, height: H } });
await pp.goto(urlP, { waitUntil: 'domcontentloaded', timeout: 240_000 });
const dl = Date.now() + 60_000;
while (Date.now() < dl) {
  await sleep(700);
  const t = await pp.screenshot({ type: 'png' }).catch(() => null);
  if (t && imageStats(decodePng(t)).coverage > 0.05) break;
}
await sleep(4500);
const cam = await pp.evaluate(() => window.__wbCam?.() ?? null);
const prodImg = decodePng(await pp.screenshot({ type: 'png' }));
await pp.close();
const prodSt = imageStats(prodImg);
console.log('产品位姿:', JSON.stringify(cam), '· 覆盖', (prodSt.coverage * 100).toFixed(1) + '%');

const [pitch, yaw] = [cam.a[0] * DEG, cam.a[1] * DEG];
const f = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
const target = [cam.p[0] + f[0] * cam.d, cam.p[1] + f[1] * cam.d, cam.p[2] + f[2] * cam.d];
const camStr = `${cam.p.map((v) => v.toFixed(4)).join(',')},${target.map((v) => v.toFixed(4)).join(',')}`;

function corrPSNR(A, B) {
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
  let mse = 0, ma = 0, mb = 0;
  for (let i = 0; i < a.length; i += 1) { const d = a[i] - bb[i]; mse += d * d; ma += a[i]; mb += bb[i]; }
  const n = a.length; ma /= n; mb /= n;
  let cn = 0, va = 0, vb = 0;
  for (let i = 0; i < n; i += 1) { const x = a[i] - ma, y = bb[i] - mb; cn += x * y; va += x * x; vb += y * y; }
  return {
    corr: +(cn / Math.sqrt((va || 1) * (vb || 1))).toFixed(4),
    psnr: +(mse > 1e-12 ? 10 * Math.log10(1 / (mse / n)) : 99).toFixed(2),
  };
}

const rows = [];
for (const fov of [38, 40, 42, 44, 46, 48, 50, 54]) {
  const p = await b.newPage({ viewport: { width: W, height: H } });
  await p.goto(`${BASE}/gpu-lab?bundle=${encodeURIComponent(BUNDLE)}&cam=${camStr}&fov=${fov}&hud=0&drs=0&dpr=1${POST}&t=${Date.now()}`,
    { waitUntil: 'domcontentloaded', timeout: 240_000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 240_000, polling: 300 }).catch(() => {});
  await sleep(8000);
  const img = decodePng(await p.screenshot({ type: 'png' }));
  await p.close();
  const st = imageStats(img);
  const q = corrPSNR(img, prodImg);
  rows.push({ fov, cov: st.coverage, ...q });
  console.log(`fov ${String(fov).padStart(2)}° → 覆盖 ${(st.coverage * 100).toFixed(1).padStart(5)}% · 相关 ${q.corr} · PSNR ${q.psnr}dB`);
}
await b.close();
rows.sort((a, b2) => b2.corr - a.corr);
const best = rows[0];
writeFileSync(resolve(OUT, `fov-sweep-${Date.now()}.json`), JSON.stringify({ productCam: cam, productCov: prodSt.coverage, post: POST, rows }, null, 2));
console.log(`\n最佳 FOV: ${best.fov}° · 相关 ${best.corr} · PSNR ${best.psnr}dB（产品 FOV 即此值）`);
