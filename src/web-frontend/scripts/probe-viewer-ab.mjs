import { createRequire } from 'node:module';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const BASE = 'http://localhost:5173';
const CONTENT = process.env.CONTENT || '/static-models/converted/%E6%A0%B8%E6%A1%83/lod-meta.json';
const VIEWERS = (process.env.VIEWERS || '/app/supersplat-viewer26/index.html,/app/supersplat-viewer-vr/index.html').split(',');
const EXTRAS = (process.env.EXTRAS || '').split('|');
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });

const j = await (await fetch(BASE + CONTENT)).json();
const b = j.tree.bound;
const c = [0, 1, 2].map((i) => (b.min[i] + b.max[i]) / 2);
const rad = Math.max(...[0, 1, 2].map((i) => (b.max[i] - b.min[i]) / 2));
const camera = encodeURIComponent(JSON.stringify({ position: [c[0], c[1], c[2] + rad * 2.4], angles: [0, 0, 0], fov: 48 }));
const tz = Date.now();
const url = (v, i) => `${BASE}${v}?content=${encodeURIComponent(CONTENT)}&noui=1&noanim=1&camera=${camera}${EXTRAS[i] || ''}&t=${tz}`;

const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu'] });
const shots = {};
for (let vi = 0; vi < VIEWERS.length; vi += 1) {
  const v = VIEWERS[vi];
  const p = await br.newPage({ viewport: { width: 960, height: 540 } });
  await p.goto(url(v, vi), { waitUntil: 'domcontentloaded', timeout: 240_000 });
  await sleep(9000);
  shots[v] = decodePng(await p.screenshot({ type: 'png' }));
  const st = imageStats(shots[v]);
  const route = await p.evaluate(() => window.__wbLodRoute ?? null).catch(() => null);
  console.log(`${v}${EXTRAS[vi] || ''} [${JSON.stringify(route)}]: 覆盖 ${(st.coverage * 100).toFixed(1)}% · 亮度 ${st.luma} · 梯度 ${st.grad}`);
  await p.screenshot({ path: resolve(OUT, `viewer-${v.replace(/[^\w]+/g, '_')}.png`) });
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
  const a = g(A), bb = g(B);
  let mse = 0, ma = 0, mb = 0;
  for (let i = 0; i < a.length; i += 1) { const d = a[i] - bb[i]; mse += d * d; ma += a[i]; mb += bb[i]; }
  const n = a.length; ma /= n; mb /= n;
  let cn = 0, va = 0, vb = 0;
  for (let i = 0; i < n; i += 1) { const x = a[i] - ma, y = bb[i] - mb; cn += x * y; va += x * x; vb += y * y; }
  return { psnr: +(10 * Math.log10(1 / (mse / n))).toFixed(2), corr: +(cn / Math.sqrt((va || 1) * (vb || 1))).toFixed(4) };
}
if (VIEWERS.length >= 2) {
  console.log('成像一致性（第1个 vs 第2个）:', JSON.stringify(cmp(shots[VIEWERS[0]], shots[VIEWERS[1]])));
}
writeFileSync(resolve(OUT, `viewer-compare-${Date.now()}.json`), JSON.stringify({ CONTENT, VIEWERS, stats: Object.fromEntries(VIEWERS.map((v) => [v, imageStats(shots[v])])) }, null, 2));
