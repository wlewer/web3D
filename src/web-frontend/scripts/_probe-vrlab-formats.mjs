#!/usr/bin/node
/** 临时取证：库里不同格式在 Spark 2.2 的真实可加载性（sog-zip / spz / ply / splat） */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');

const BASE = process.env.BASE_URL || 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const all = [];
for (let p = 1; p <= 3; p += 1) {
  const r = await (await fetch(`http://localhost:8000/api/v1/models/public?page=${p}&page_size=100`)).json();
  all.push(...(r.data || []));
}
const pick = (re) => all.find((m) => re.test(m.model_url || '') || re.test(m.model_url_fallback || '') || re.test(m.stream_url || ''));
const cases = [
  ['sog-zip', pick(/\.sog$/), (m) => m.model_url_fallback || m.model_url],
  ['spz', pick(/\.spz$/), (m) => m.model_url],
  ['ply', pick(/\.ply$/), (m) => m.model_url],
  ['splat', pick(/\.splat$/), (m) => m.model_url],
].filter(([, m]) => m);
console.log('候选:', cases.map(([k, m]) => `${k}=${m.name}`).join(' / '));

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
const errs = [];
page.on('console', (c) => { if (c.type() === 'error' || c.text().includes('Worker error')) errs.push(c.text().slice(0, 100)); });

for (const [kind, m, urlOf] of cases) {
  const url = urlOf(m);
  if (!url) { console.log(`${kind}: 无 URL`); continue; }
  errs.length = 0;
  await page.goto(`${BASE}/vr-lab?vr=1&orbit=0&model=${encodeURIComponent(url)}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  let ok = false;
  try { await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, { timeout: 60000 }); ok = true; } catch { /* noop */ }
  const splats = ok ? await page.evaluate(() => (window.__vrLab.meshes ?? []).reduce((n, x) => n + (x?.packedSplats?.numSplats ?? 0), 0)) : 0;
  const err = ok ? null : await page.evaluate(() => document.body.innerText.match(/加载失败[^\n]*/)?.[0] ?? null);
  console.log(`${kind.padEnd(8)} ready=${ok ? 'Y' : 'N'} splats=${splats} ${err ? '| ' + err.slice(0, 80) : ''} ${errs[0] ? '| ' + errs[0] : ''}`);
}
await browser.close();

