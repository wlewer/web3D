import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 官方 viewer 参数验证：budget（高斯预算）与 fullload（先下完再出画）
 * -------------------------------------------------------------------------
 * 目的：拿到"同一资产、不同策略"的可控对照，用于公平比较 LOD 流式 vs 全量。
 * 度量：首帧、载荷（CDP）、覆盖、fps。
 */
const BASE = 'http://localhost:5173';
const VIEWER = process.env.VIEWER || '/app/supersplat-viewer-next/index.html';
const ASSET = process.env.ASSET || '/static-models/converted/%E5%86%B0%E6%B2%B3%E6%9C%9F%E5%93%BA%E4%B9%B3%E5%8A%A8%E7%89%A9%E5%B1%95%E5%8E%85/lod-meta.json';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const W = 1280, H = 720;
const DWELL = Number(process.env.DWELL || 12_000);

const CASES = JSON.parse(process.env.CASES || JSON.stringify([
  { label: '默认（流式+引擎预算）', extra: '' },
  { label: 'budget=2（限 200 万高斯）', extra: '&budget=2' },
  { label: 'budget=8（限 800 万高斯）', extra: '&budget=8' },
  { label: 'fullload（先下完再出画）', extra: '&fullload' },
]));

async function run(c) {
  const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: [] });
  const p = await br.newPage({ viewport: { width: W, height: H } });
  await p.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch { /* ignore */ } });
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
  await p.goto(`${BASE}${VIEWER}?content=${encodeURIComponent(ASSET)}&noui=1&noanim=1${c.extra}`, { waitUntil: 'domcontentloaded', timeout: 300_000 });
  let firstMs = null;
  const dl = Date.now() + 120_000;
  while (Date.now() < dl) {
    await sleep(300);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (buf && imageStats(decodePng(buf)).coverage > 0.05) { firstMs = Date.now() - t0; break; }
  }
  await sleep(DWELL);
  const bytesAt = bytes, reqsAt = reqs;
  const st = imageStats(decodePng(await p.screenshot({ type: 'png' })));
  const fps = Math.max(...await Promise.all([0, 1, 2].map(async () => p.evaluate(async () => new Promise((res) => {
    let k = 0; const t1 = performance.now();
    const tick = () => { k += 1; if (performance.now() - t1 < 1200) requestAnimationFrame(tick); else res(k / ((performance.now() - t1) / 1000)); };
    requestAnimationFrame(tick);
  })).catch(() => 0))));
  await br.close();
  return { label: c.label, extra: c.extra, firstMs, fps: +fps.toFixed(1), payloadMB: +(bytesAt / 1048576).toFixed(1), reqs: reqsAt, coverage: +(st.coverage * 100).toFixed(1) };
}

const rows = [];
for (const c of CASES) {
  const r = await run(c);
  rows.push(r);
  console.log(`${r.label.padEnd(26)} 首帧 ${String(r.firstMs ?? '—').padStart(6)}ms · 载荷 ${String(r.payloadMB).padStart(6)}MB/${String(r.reqs).padStart(4)} 请求 · 覆盖 ${String(r.coverage).padStart(5)}% · fps ${r.fps}`);
}
writeFileSync(resolve(OUT, `engine-params-${Date.now()}.json`), JSON.stringify({ ASSET, rows }, null, 2));
