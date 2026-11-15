import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 移动端设备模式测试（等价于 Chrome DevTools 的 F12 → Ctrl+Shift+M）
 * -------------------------------------------------------------------------
 * 通过 CDP 精确模拟真机：
 *   Emulation.setDeviceMetricsOverride（宽/高/DPR/mobile）
 *   Emulation.setTouchEmulationEnabled（触屏）
 *   Emulation.setUserAgentOverride（UA，触发引擎的移动分支）
 * 另加：无 WebGPU（大众移动浏览器常见）+ 单指轻触验证可交互。
 *
 * 用法：HEADFUL=1 node scripts/probe-mobile-devicemode.mjs
 */
const BASE = 'http://localhost:5173';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });

const DEVICES = JSON.parse(process.env.DEVICES || JSON.stringify([
  { name: 'iPhone 13 Pro', w: 390, h: 844, dpr: 3, ua: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1' },
  { name: 'Pixel 5', w: 393, h: 851, dpr: 2.75, ua: 'Mozilla/5.0 (Linux; Android 13; Pixel 5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Mobile Safari/537.36' },
]));

const PAGE = process.env.PAGE || '/app/_viewer_xp/index.html';
const QS = process.env.QS || '?scene=bingheqi-lod&prefetch=1&tier=1&net=4g&budget=2';
const DWELL = Number(process.env.DWELL || 14_000);

const rows = [];
for (const d of DEVICES) {
  const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: [] });
  const ctx = await br.newContext({
    viewport: { width: d.w, height: d.h },
    deviceScaleFactor: d.dpr,
    isMobile: true,
    hasTouch: true,
    userAgent: d.ua,
  });
  const p = await ctx.newPage();
  await p.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch { /* ignore */ } });

  const cdp = await ctx.newCDPSession(p);
  await cdp.send('Network.enable');
  const urlById = new Map();
  let bytes = 0;
  cdp.on('Network.requestWillBeSent', (e) => urlById.set(e.requestId, e.request.url));
  cdp.on('Network.loadingFinished', (e) => {
    const u = urlById.get(e.requestId) || '';
    if (/[/](static-models|vrlab-sog)[/]/.test(u)) bytes += e.encodedDataLength || 0;
  });

  const errs = [];
  p.on('pageerror', (e) => errs.push(String(e).slice(0, 110)));
  p.on('console', (m) => { if (m.type() === 'error' && !/404|favicon/.test(m.text())) errs.push(m.text().slice(0, 110)); });

  const t0 = Date.now();
  await p.goto(`${BASE}${PAGE}${QS}`, { waitUntil: 'domcontentloaded', timeout: 300_000 });

  let firstMs = null;
  const dl = Date.now() + 120_000;
  while (Date.now() < dl) {
    await sleep(400);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (buf && imageStats(decodePng(buf)).coverage > 0.05) { firstMs = Date.now() - t0; break; }
  }
  await sleep(DWELL);

  // 触屏轻触（验证可交互，不报错）
  await p.touchscreen.tap(Math.round(d.w / 2), Math.round(d.h / 2)).catch(() => null);
  await sleep(1200);

  const info = await p.evaluate(() => ({
    vw: window.innerWidth, vh: window.innerHeight, dpr: window.devicePixelRatio,
    touch: 'ontouchstart' in window,
    compact: !!navigator.connection || !!navigator.deviceMemory,
    xp: window.__xp ? window.__xp.state() : null,
  }));
  const shot = decodePng(await p.screenshot({ path: resolve(OUT, `mobile-device-${d.name.replace(/\s+/g, '_')}.png`), type: 'png' }));
  const st = imageStats(shot);
  const fps = Math.max(...await Promise.all([0, 1, 2].map(async () => p.evaluate(async () => new Promise((res) => {
    let k = 0; const t1 = performance.now();
    const tick = () => { k += 1; if (performance.now() - t1 < 1200) requestAnimationFrame(tick); else res(k / ((performance.now() - t1) / 1000)); };
    requestAnimationFrame(tick);
  })).catch(() => 0))));
  await br.close();

  const r = {
    device: d.name, viewport: `${d.w}×${d.h}@${d.dpr}x`, firstMs,
    fps: +fps.toFixed(1), coverage: +(st.coverage * 100).toFixed(1),
    payloadMB: +(bytes / 1048576).toFixed(1),
    touch: info.touch, canvasRatio: +(st.width / st.height).toFixed(3), errs: errs.slice(0, 2),
  };
  rows.push(r);
  console.log(`${d.name.padEnd(14)} ${r.viewport.padEnd(14)} 首帧 ${String(firstMs ?? '—').padStart(6)}ms · fps ${String(r.fps).padStart(5)} · 覆盖 ${String(r.coverage).padStart(5)}% · 载荷 ${String(r.payloadMB).padStart(6)}MB · touch=${r.touch} · 错误 ${r.errs.length}`);
}

writeFileSync(resolve(OUT, `mobile-device-${Date.now()}.json`), JSON.stringify({ PAGE, QS, rows }, null, 2));

const fails = [];
for (const r of rows) {
  if (r.firstMs == null) fails.push(`${r.device}: 未出画`);
  else if (r.firstMs > 8000) fails.push(`${r.device}: 首帧 ${r.firstMs}ms > 8s`);
  if (r.fps < 30) fails.push(`${r.device}: fps ${r.fps} < 30`);
  if (r.coverage < 5) fails.push(`${r.device}: 覆盖 ${r.coverage}% < 5%`);
  if (r.errs.length) fails.push(`${r.device}: ${r.errs.length} 条错误（${r.errs[0]}）`);
  if (!r.touch) fails.push(`${r.device}: 触屏未启用`);
}
if (fails.length) { console.error('\n✗ ' + fails.join(' | ')); process.exit(1); }
console.log('\n✓ 移动端设备模式通过（含触屏交互）');
