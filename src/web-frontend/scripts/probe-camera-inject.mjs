import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { decodePng, imageStats } from './lib/png.mjs';

const require = createRequire(import.meta.url);
const pw = require('C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * 相机注入验证：用 settings.json 的 cameras[0].initial 给场景固定机位
 * -------------------------------------------------------------------------
 * 目的：① 证明"不改引擎也能控机位" ② 让不同案例的取景可比（覆盖率可解释）
 */
const BASE = 'http://localhost:5173';
const ASSET = process.env.ASSET || '/static-models/converted/%E5%86%B0%E6%B2%9F%E5%93%BA%E4%B9%B3%E5%8A%A8%E7%89%A9%E5%B1%95%E5%8E%85/lod-meta.json';
const SETTINGS = process.env.SETTINGS || '/viewer-settings/bingheqi-fit.json';
const OUT = resolve('test-artifacts');
mkdirSync(OUT, { recursive: true });
const W = 1280, H = 720;

const shots = {};
const br = await pw.chromium.launch({ channel: 'chrome', headless: false, args: [] });
for (const useSettings of [false, true]) {
  const p = await br.newPage({ viewport: { width: W, height: H } });
  await p.addInitScript(() => { try { Object.defineProperty(navigator, 'gpu', { get: () => undefined, configurable: true }); } catch { /* ignore */ } });
  const q = `content=${encodeURIComponent(ASSET)}&noui=1&noanim=1&budget=2` + (useSettings ? `&settings=${encodeURIComponent(SETTINGS)}` : '');
  const t0 = Date.now();
  await p.goto(`${BASE}/app/supersplat-viewer-next/index.html?${q}`, { waitUntil: 'domcontentloaded', timeout: 300_000 });
  let firstMs = null;
  const dl = Date.now() + 120_000;
  while (Date.now() < dl) {
    await sleep(300);
    const buf = await p.screenshot({ type: 'png' }).catch(() => null);
    if (buf && imageStats(decodePng(buf)).coverage > 0.05) { firstMs = Date.now() - t0; break; }
  }
  await sleep(9000);
  const img = decodePng(await p.screenshot({ type: 'png' }));
  const st = imageStats(img);
  shots[useSettings ? 'withSettings' : 'default'] = { img, st, firstMs };
  await p.screenshot({ path: resolve(OUT, `camera-fit-${useSettings ? 'on' : 'off'}.png`) });
  console.log(`${useSettings ? '注入机位' : '默认取景'} → 首帧 ${firstMs ?? '—'}ms · 覆盖 ${(st.coverage * 100).toFixed(1)}% · 梯度 ${st.grad} · 亮度 ${st.luma}`);
  await p.close();
}
await br.close();

const a = shots.default.st, b = shots.withSettings.st;
const fails = [];
if (b.coverage <= a.coverage * 1.2) fails.push(`注入机位后覆盖未明显提升（${(a.coverage * 100).toFixed(1)}% → ${(b.coverage * 100).toFixed(1)}%）`);
writeFileSync(resolve(OUT, `camera-fit-${Date.now()}.json`), JSON.stringify({ ASSET, SETTINGS, def: a, fit: b, fails }, null, 2));

if (fails.length) { console.error('✗ ' + fails.join(' | ')); process.exit(1); }
console.log(`\n✓ 相机注入生效：覆盖 ${(a.coverage * 100).toFixed(1)}% → ${(b.coverage * 100).toFixed(1)}%（不改引擎）`);
