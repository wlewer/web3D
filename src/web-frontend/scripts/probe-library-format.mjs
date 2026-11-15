import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 模型库格式对比：LOD（流式） vs 单文件 SOG
 * -------------------------------------------------------------------------
 * 每个 case 独立浏览器；无 WebGPU（模拟大众浏览器）；next 基线。
 * 度量：首帧可见、稳定 fps、**内容载荷**（CDP 实测）、画面覆盖、错误数。
 */
const BASE = 'http://localhost:5173';
const VIEWER = process.env.VIEWER || '/app/supersplat-viewer-next/index.html';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const W = Number(process.env.W || 1280);
const H = Number(process.env.H || 720);
const DWELL = Number(process.env.DWELL || 12_000);
const EXTRA = process.env.EXTRA || '';   // 追加参数（如 &settings=... &budget=2）

const CASES_RAW = process.env.CASES_FILE ? readFileSync(process.env.CASES_FILE, 'utf8') : null;
const CASES = JSON.parse(CASES_RAW || process.env.CASES || JSON.stringify([
  { label: '冰河期 LOD(57.0M)', url: '/static-models/converted/%E5%86%B0%E6%B2%B3%E6%9C%9F%E5%93%BA%E4%B9%B3%E5%8A%A8%E7%89%A9%E5%B1%95%E5%8E%85/lod-meta.json' },
  { label: '冰河期 SOG(368MB)', url: '/static-models/ztx/11/3/%E5%86%B0%E6%B2%B3%E6%9C%9F%E5%93%BA%E4%B9%B3%E5%8A%A8%E7%89%A9%E5%B1%95%E5%8E%85.sog' },
  { label: '刘祠堂背 LOD(32.5M)', url: '/static-models/converted/%E4%B8%BD%E6%B0%B4%E8%8E%B2%E9%83%BD%E5%88%98%E7%A5%A0%E5%A0%82%E8%83%8C%E5%8E%86%E5%8F%B2%E6%96%87%E5%8C%96%E8%A1%97%E5%8C%BA/lod-meta.json' },
  { label: '刘祠堂背 SOG(186MB)', url: '/static-models/ztx/10-29/%E4%B8%BD%E6%B0%B4%E8%8E%B2%E9%83%BD%E5%88%98%E7%A5%A0%E5%A0%82%E8%83%8C%E5%8E%86%E5%8F%B2%E6%96%87%E5%8C%96%E8%A1%97%E5%8C%BA.sog' },
  { label: '摄影展 LOD(27.5M)', url: '/static-models/converted/2026%E5%B9%B4%E4%B8%BD%E6%B0%B4%E4%B8%96%E7%95%8C%E6%91%84%E5%BD%B1/lod-meta.json' },
  { label: '摄影展 SOG(162MB)', url: '/static-models/ztx/10-29/2026%E5%B9%B4%E4%B8%BD%E6%B0%B4%E4%B8%96%E7%95%8C%E6%91%84%E5%BD%B1.sog' },
]));

const rows = [];
for (const c of CASES) {
  const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: [] });
  const p = await br.newPage({ viewport: { width: W, height: H } });
  await p.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch { /* ignore */ } });
  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 100)));

  const cdp = await p.context().newCDPSession(p);
  await cdp.send('Network.enable');
  const urlById = new Map();
  let bytes = 0;
  let reqs = 0;
  cdp.on('Network.requestWillBeSent', (e) => urlById.set(e.requestId, e.request.url));
  cdp.on('Network.loadingFinished', (e) => {
    const u = urlById.get(e.requestId) || '';
    if (/[/](static-models|vrlab-sog)[/]/.test(u)) { bytes += e.encodedDataLength || 0; reqs += 1; }
  });

  const t0 = Date.now();
  await p.goto(`${BASE}${VIEWER}?content=${encodeURIComponent(c.url)}&noui=1&noanim=1${EXTRA}${c.extra || ''}`, { waitUntil: 'domcontentloaded', timeout: 300_000 });

  let firstMs = null;
  const dl = Date.now() + 120_000;
  while (Date.now() < dl) {
    await sleep(300);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (buf && imageStats(decodePng(buf)).coverage > 0.05) { firstMs = Date.now() - t0; break; }
  }
  await sleep(DWELL);
  const bytesAt = bytes;
  const st = imageStats(decodePng(await p.screenshot({ type: 'png' })));
  // fps：3 次取最优
  const samples = [];
  for (let i = 0; i < 3; i += 1) {
    samples.push(await p.evaluate(async () => new Promise((res) => {
      let k = 0; const t1 = performance.now();
      const tick = () => { k += 1; if (performance.now() - t1 < 1200) requestAnimationFrame(tick); else res(k / ((performance.now() - t1) / 1000)); };
      requestAnimationFrame(tick);
    })).catch(() => 0));
  }
  await p.screenshot({ path: resolve(OUT, `lib-${c.label.replace(/[^\w\u4e00-\u9fa5]+/g, '_')}.png`) });
  await br.close();

  const row = {
    label: c.label, firstMs, fps: +Math.max(...samples).toFixed(1),
    payloadMB: +(bytesAt / 1048576).toFixed(1), requests: reqs,
    coverage: +(st.coverage * 100).toFixed(1), luma: st.luma, grad: st.grad, errs: errs.slice(0, 2),
  };
  rows.push(row);
  console.log(`${row.label.padEnd(22)} 首帧 ${String(row.firstMs ?? '—').padStart(5)}ms · fps ${String(row.fps).padStart(5)} · 载荷 ${String(row.payloadMB).padStart(6)}MB/${row.requests} 请求 · 覆盖 ${row.coverage}% · 错误 ${row.errs.length}`);
}

writeFileSync(resolve(OUT, `lib-format-${Date.now()}.json`), JSON.stringify({ VIEWER, W, H, DWELL, rows }, null, 2));
console.log('\n| 案例 | 首帧 | fps | 载荷 | 覆盖 | 错误 |');
console.log('| --- | --- | --- | --- | --- | --- |');
for (const r of rows) console.log(`| ${r.label} | ${r.firstMs ?? '—'} ms | ${r.fps} | **${r.payloadMB} MB** | ${r.coverage}% | ${r.errs.length} |`);
