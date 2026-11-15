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
const FOV = Number(process.env.FOV || 48);
const W = Number(process.env.W || 960);
const H = Number(process.env.H || 540);
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const DEG = Math.PI / 180;

const b = await pw.chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu'] });

// ① 产品基准（同机位、全后期由产品自己负责）
const pp = await b.newPage({ viewport: { width: W, height: H } });
await pp.goto(`${BASE}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(SPZ)}&noui=1&webgl=1&noanim=1`,
  { waitUntil: 'domcontentloaded', timeout: 240_000 });
const dl = Date.now() + 90_000;
while (Date.now() < dl) {
  await sleep(700);
  const t = await pp.screenshot({ type: 'png' }).catch(() => null);
  if (t && imageStats(decodePng(t)).coverage > 0.05) break;
}
await sleep(5000);
const cam = await pp.evaluate(() => window.__wbCam?.() ?? null);
const prodImg = decodePng(await pp.screenshot({ type: 'png' }));
await pp.close();
const prodSt = imageStats(prodImg);
console.log(`产品: ${W}×${H} · 覆盖 ${(prodSt.coverage * 100).toFixed(1)}% · 亮度 ${prodSt.luma} · 梯度 ${prodSt.grad}`);

const [pitch, yaw] = [cam.a[0] * DEG, cam.a[1] * DEG];
const f = [-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch)];
const target = [cam.p[0] + f[0] * cam.d, cam.p[1] + f[1] * cam.d, cam.p[2] + f[2] * cam.d];
const camStr = `${cam.p.map((v) => v.toFixed(4)).join(',')},${target.map((v) => v.toFixed(4)).join(',')}`;

function metrics(A, B) {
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
  return { corr: +(cn / Math.sqrt((va || 1) * (vb || 1))).toFixed(4), psnr: +(mse > 1e-12 ? 10 * Math.log10(1 / (mse / n)) : 99).toFixed(2) };
}

const TRUNCS = (process.env.TRUNCS || '1.4,1.6,1.7,1.8,2.0').split(',').map(Number);
const SHARPS = (process.env.SHARPS || '0,0.3').split(',').map(Number);
const cases = [];
for (const trunc of TRUNCS) {
  for (const sharp of SHARPS) {
    cases.push({ trunc, sharp, q: `&trunc=${trunc}&sharp=${sharp}&tm=aces&vig=0.15&bloom=0.2` });
  }
}

/** 稳定帧守卫：避免偶发空帧/未应用相机导致"覆盖 100%、相关 0"的假数据 */
async function stableShot(page) {
  let prev = null;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const img = decodePng(await page.screenshot({ type: 'png' }));
    const st = imageStats(img);
    const ok = st.coverage > 0.02 && st.coverage < 0.9;
    if (prev && ok && Math.abs(st.coverage - prev) < 0.01) return { img, st, attempts: attempt + 1 };
    if (!prev) prev = st.coverage;
    else prev = st.coverage;
    await new Promise((r) => setTimeout(r, 1500));
  }
  const img = decodePng(await page.screenshot({ type: 'png' }));
  return { img, st: imageStats(img), attempts: 4 };
}

const rows = [];
for (const c of cases) {
  const p = await b.newPage({ viewport: { width: W, height: H } });
  await p.goto(`${BASE}/gpu-lab?bundle=${encodeURIComponent(BUNDLE)}&cam=${camStr}&fov=${FOV}&hud=0&drs=0&dpr=1${c.q}&t=${Date.now()}`,
    { waitUntil: 'domcontentloaded', timeout: 240_000 });
  await p.waitForFunction(() => window.__splatReady === true, undefined, { timeout: 240_000, polling: 300 }).catch(() => {});
  await sleep(8000);
  const shot = await stableShot(p);
  await p.close();
  const img = shot.img, st = shot.st;
  const m = metrics(img, prodImg);
  const bad = st.coverage >= 0.9 || st.coverage <= 0.02;
  rows.push({ trunc: c.trunc, sharp: c.sharp, cov: st.coverage, luma: st.luma, grad: st.grad, ...m, bad, attempts: shot.attempts });
  console.log(`σ ${c.trunc}${c.sharp ? ' +锐化0.3' : '         '} → 覆盖 ${(st.coverage * 100).toFixed(1).padStart(5)}% · 相关 ${m.corr} · PSNR ${m.psnr}dB${bad ? ' ✗不稳定' : ''}（采样 ${shot.attempts} 次）`);
}
await b.close();
const good = rows.filter((r) => !r.bad);
(good.length ? good : rows).sort((x, y2) => y2.psnr - x.psnr);
rows.sort((x, y2) => (y2.bad ? -1 : y2.psnr) - (x.bad ? -1 : x.psnr));
writeFileSync(resolve(OUT, `quality-ladder-${W}x${H}-${Date.now()}.json`), JSON.stringify({ product: { cam, cov: prodSt.coverage, luma: prodSt.luma, grad: prodSt.grad }, fov: FOV, rows }, null, 2));
console.log(`\n最佳: σ ${rows[0].trunc}${rows[0].sharp ? ' +锐化0.3' : ''} → 相关 ${rows[0].corr} · PSNR ${rows[0].psnr}dB`);
