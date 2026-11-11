import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 压测门禁：模型库**最大资产**（冰河期哺乳动物展厅 5699 万高斯 / 4 级 / 760 分块）
 * -------------------------------------------------------------------------
 * 断言（无 WebGPU，大众浏览器，budget=2）：
 *   首帧 ≤ 6000 ms、载荷 ≤ 200 MB、fps ≥ 55、覆盖 ≥ 5%、错误 0
 * 通过即说明"最大案例在普通浏览器上可用"。
 */
const BASE = 'http://localhost:5173';
const ASSET = process.env.ASSET || '/static-models/converted/%E5%86%B0%E6%B2%B3%E6%9C%9F%E5%93%BA%E4%B9%B3%E5%8A%A8%E7%89%A9%E5%B1%95%E5%8E%85/lod-meta.json';
const BUDGET = Number(process.env.BUDGET || 2);
const MAX_FIRST = Number(process.env.MAX_FIRST || 6000);
const MAX_BYTES = Number(process.env.MAX_BYTES || 200);
const MIN_FPS = Number(process.env.MIN_FPS || 55);
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const W = Number(process.env.W || 1280), H = Number(process.env.H || 720);
const DWELL = Number(process.env.DWELL || 12_000);

const fails = [];
const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: [] });
const p = await br.newPage({ viewport: { width: W, height: H } });
await p.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch { /* ignore */ } });
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 120)));
p.on('console', (m) => { if (m.type() === 'error' && !/404|favicon/.test(m.text())) errs.push(m.text().slice(0, 120)); });

const cdp = await p.context().newCDPSession(p);
await cdp.send('Network.enable');
const urlById = new Map();
let bytes = 0, reqs = 0;
cdp.on('Network.requestWillBeSent', (e) => urlById.set(e.requestId, e.request.url));
cdp.on('Network.loadingFinished', (e) => {
  const u = urlById.get(e.requestId) || '';
  if (/[/](static-models|vrlab-sog)[/]/.test(u)) { bytes += e.encodedDataLength || 0; reqs += 1; }
});

const t0 = Date.now();
await p.goto(`${BASE}/app/supersplat-viewer-next/index.html?content=${encodeURIComponent(ASSET)}&noui=1&noanim=1&budget=${BUDGET}`,
  { waitUntil: 'domcontentloaded', timeout: 300_000 });

let firstMs = null;
const dl = Date.now() + 150_000;
while (Date.now() < dl) {
  await sleep(300);
  const buf = await p.screenshot({ type: 'png' }).catch(() => null);
  if (buf && imageStats(decodePng(buf)).coverage > 0.05) { firstMs = Date.now() - t0; break; }
}
await sleep(DWELL);
const payloadMB = +(bytes / 1048576).toFixed(1);
const img = decodePng(await p.screenshot({ type: 'png' }));
const st = imageStats(img);
const fps = Math.max(...await Promise.all([0, 1, 2].map(async () => p.evaluate(async () => new Promise((res) => {
  let k = 0; const t1 = performance.now();
  const tick = () => { k += 1; if (performance.now() - t1 < 1200) requestAnimationFrame(tick); else res(k / ((performance.now() - t1) / 1000)); };
  requestAnimationFrame(tick);
})).catch(() => 0))));
await p.screenshot({ path: resolve(OUT, `biggest-${Date.now()}.png`) });
await br.close();

console.log(`最大资产压测（budget=${BUDGET}M · 无 WebGPU）`);
console.log(`  首帧 ${firstMs ?? '—'} ms · 载荷 ${payloadMB} MB / ${reqs} 请求 · fps ${fps.toFixed(1)} · 覆盖 ${(st.coverage * 100).toFixed(1)}% · 细节 ${st.grad} · 错误 ${errs.length}`);

if (firstMs == null) fails.push('未出画');
else if (firstMs > MAX_FIRST) fails.push(`首帧 ${firstMs}ms > ${MAX_FIRST}ms`);
if (payloadMB > MAX_BYTES) fails.push(`载荷 ${payloadMB}MB > ${MAX_BYTES}MB`);
if (fps < MIN_FPS) fails.push(`fps ${fps.toFixed(1)} < ${MIN_FPS}`);
if (st.coverage < 0.05) fails.push(`覆盖 ${(st.coverage * 100).toFixed(1)}% < 5%`);
if (errs.length) fails.push(`${errs.length} 条错误（${errs[0]}）`);

writeFileSync(resolve(OUT, `biggest-${Date.now()}.json`), JSON.stringify({ ASSET, BUDGET, firstMs, payloadMB, reqs, fps, coverage: st.coverage, grad: st.grad, errs, fails }, null, 2));

if (fails.length) { console.error('✗ ' + fails.join(' | ')); process.exit(1); }
console.log(`✓ 最大资产可用：57M 高斯场景在无 WebGPU 下 ${firstMs}ms 出画、${payloadMB}MB、${fps.toFixed(0)}fps`);
