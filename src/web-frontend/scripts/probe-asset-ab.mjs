import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BASE = 'http://localhost:5173';
const VIEWER = process.env.VIEWER || '/app/supersplat-viewer-next/index.html';
const ASSETS = (process.env.ASSETS || '/vrlab-sog/euro-d25-sh3.sog,/vrlab-sog/euro-d25-sh2.sog').split(',');
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const W = 960, H = 540;

const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: [] });
const shots = {};
for (const a of ASSETS) {
  const p = await br.newPage({ viewport: { width: W, height: H } });
  await p.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch {} });
  // 相机：默认取景（SOG 无 bound，交给引擎）
  await p.goto(`${BASE}${VIEWER}?content=${encodeURIComponent(a)}&noui=1&noanim=1`, { waitUntil: 'domcontentloaded', timeout: 240_000 });
  const dl = Date.now() + 45_000;
  while (Date.now() < dl) {
    await sleep(500);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (buf && imageStats(decodePng(buf)).coverage > 0.05) break;
  }
  await sleep(4000);
  shots[a] = decodePng(await p.screenshot({ type: 'png' }));
  const st = imageStats(shots[a]);
  console.log(`${a}: 覆盖 ${(st.coverage * 100).toFixed(1)}% · 亮度 ${st.luma} · 梯度 ${st.grad}`);
  await p.screenshot({ path: resolve(OUT, `asset-ab-${a.split('/').pop()}-${Date.now()}.png`) });
  await p.close();
}
await br.close();

function cmp(A, B) {
  const w = Math.min(A.width, B.width), h = Math.min(A.height, B.height);
  const g = (img) => {
    const o = new Float32Array(w * h);
    for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) {
      const i = (y * img.width + x) * 4;
      o[y * w + x] = (img.rgba[i] * 0.299 + img.rgba[i + 1] * 0.587 + img.rgba[i + 2] * 0.114) / 255;
    }
    return o;
  };
  const a = g(A), b = g(B);
  let mse = 0, ma = 0, mb = 0;
  for (let i = 0; i < a.length; i += 1) { const d = a[i] - b[i]; mse += d * d; ma += a[i]; mb += b[i]; }
  const n = a.length; ma /= n; mb /= n;
  let cn = 0, va = 0, vb = 0;
  for (let i = 0; i < n; i += 1) { const x = a[i] - ma, y = b[i] - mb; cn += x * y; va += x * x; vb += y * y; }
  return { psnr: +(10 * Math.log10(1 / (mse / n))).toFixed(2), corr: +(cn / Math.sqrt((va || 1) * (vb || 1))).toFixed(4) };
}
if (ASSETS.length >= 2) console.log('差异（第1 vs 第2）:', JSON.stringify(cmp(shots[ASSETS[0]], shots[ASSETS[1]])));
writeFileSync(resolve(OUT, `asset-ab-${Date.now()}.json`), JSON.stringify({ VIEWER, ASSETS, stats: Object.fromEntries(ASSETS.map((a) => [a, imageStats(shots[a])])) }, null, 2));
