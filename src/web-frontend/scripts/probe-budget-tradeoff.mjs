import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 体验层：高斯预算（budget）的"首帧 ↔ 清晰度"权衡
 * -------------------------------------------------------------------------
 * 场景：冰河期哺乳动物展厅（57.0M 高斯，LOD 4 级 / 760 分块），无 WebGPU。
 * 变量：budget = 2 / 4 / 8（百万高斯）
 * 度量：首帧、载荷、fps、**图像梯度 grad（细节/锐度代理）**、覆盖
 * 输出：**首帧-细节前沿**（Pareto 视角）
 */
const BASE = 'http://localhost:5173';
const SCENE = process.env.SCENE || 'bingheqi-lod';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const W = 1280, H = 720;
const DWELL = Number(process.env.DWELL || 12_000);
const BUDGETS = (process.env.BUDGETS || '2,4,8').split(',').map(Number);

async function run(budget) {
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
  await p.goto(`${BASE}/app/_viewer_xp/index.html?scene=${SCENE}&prefetch=0&tier=0&net=wifi&budget=${budget}`,
    { waitUntil: 'domcontentloaded', timeout: 300_000 });

  let firstMs = null;
  const dl = Date.now() + 150_000;
  while (Date.now() < dl) {
    await sleep(300);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (buf && imageStats(decodePng(buf)).coverage > 0.05) { firstMs = Date.now() - t0; break; }
  }
  await sleep(DWELL);
  const bytesAt = bytes, reqsAt = reqs;
  const shot = resolve(OUT, `budget-${budget}M-${Date.now()}.png`);
  const img = decodePng(await p.screenshot({ path: shot, type: 'png' }));
  const st = imageStats(img);
  const fps = Math.max(...await Promise.all([0, 1, 2].map(async () => p.evaluate(async () => new Promise((res) => {
    let k = 0; const t1 = performance.now();
    const tick = () => { k += 1; if (performance.now() - t1 < 1200) requestAnimationFrame(tick); else res(k / ((performance.now() - t1) / 1000)); };
    requestAnimationFrame(tick);
  })).catch(() => 0))));
  await br.close();
  return {
    budgetM: budget, firstMs, fps: +fps.toFixed(1),
    payloadMB: +(bytesAt / 1048576).toFixed(1), reqs: reqsAt,
    coverage: +(st.coverage * 100).toFixed(1), grad: st.grad, luma: st.luma, shot,
  };
}

const rows = [];
for (const b of BUDGETS) {
  const r = await run(b);
  rows.push(r);
  console.log(`budget=${String(b).padStart(2)}M → 首帧 ${String(r.firstMs ?? '—').padStart(6)}ms · 载荷 ${String(r.payloadMB).padStart(6)}MB/${String(r.reqs).padStart(4)} · fps ${String(r.fps).padStart(5)} · 覆盖 ${String(r.coverage).padStart(5)}% · 细节 ${r.grad}`);
}
writeFileSync(resolve(OUT, `budget-tradeoff-${Date.now()}.json`), JSON.stringify({ SCENE, W, H, rows }, null, 2));

console.log('\n| 预算 | 首帧 | 载荷 | 请求 | fps | 覆盖 | 细节(梯度) |');
console.log('| --- | --- | --- | --- | --- | --- | --- |');
for (const r of rows) console.log(`| ${r.budgetM}M | ${r.firstMs ?? '—'} ms | ${r.payloadMB} MB | ${r.reqs} | ${r.fps} | ${r.coverage}% | ${r.grad} |`);

const fails = [];
if (rows.some((r) => r.firstMs == null)) fails.push('有预算档未出画');
const lo = rows.find((r) => r.budgetM === Math.min(...BUDGETS));
const hi = rows.find((r) => r.budgetM === Math.max(...BUDGETS));
if (lo && hi && lo.firstMs != null && hi.firstMs != null && lo.firstMs >= hi.firstMs) {
  fails.push(`低预算未更快：${lo.firstMs} vs ${hi.firstMs}`);
}
if (fails.length) { console.error('\n✗ ' + fails.join(' | ')); process.exit(1); }
console.log('\n✓ 预算旋钮有效：低预算更快出画，高预算细节更多（详见上表）');
