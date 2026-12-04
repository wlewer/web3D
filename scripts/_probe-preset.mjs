import { chromium } from 'playwright';

const KEY = 'preset:cherry_ring';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
const logs = [];
p.on('console', (m) => { const t = m.text(); if (/图案清单|pattern|preset/i.test(t)) logs.push(t.slice(0, 140)); });
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
let card = null;
for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes('大橘猫')) { card = c; break; }
for (let i = 0; i < 40 && !card; i++) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(700); for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText().catch(() => '')).includes('大橘猫')) { card = c; break; } }
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(1); }
await card.click();
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
for (let i = 0; i < 200; i++) { await p.waitForTimeout(150); const ok = await f.evaluate(() => !!(window.__wbFxPanel && window.__wbFxPanel.list)).catch(() => false); if (ok) break; }
await p.waitForTimeout(2500);

const before = await f.evaluate((KEY) => {
  const list = window.__wbFxPanel.list().map((s) => s.key);
  const cards = [...document.querySelectorAll('button[data-fx]')].map((b2) => b2.dataset.fx);
  return { list, cards, hasPreset: list.includes(KEY), firstCard: cards[0] || null };
}, KEY);

const clicked = await f.evaluate((KEY) => {
  const btn = document.querySelector('#wb-fx-btn');
  if (btn && !document.querySelector('.wb-fx-open')) btn.click();
  const el = document.querySelector('button[data-fx="' + KEY + '"]');
  if (!el) return { ok: false, cards: [...document.querySelectorAll('button[data-fx]')].map((x) => x.dataset.fx) };
  el.click();
  return { ok: true, label: el.textContent.trim() };
}, KEY);

for (let i = 0; i < 40; i++) {
  await p.waitForTimeout(250);
  const st = await f.evaluate(() => (window.__wbStrategiesState ? window.__wbStrategiesState() : null)).catch(() => null);
  if (st && st.strategy === 'ring') break;
}
const after = await f.evaluate(() => {
  const st = window.__wbStrategiesState ? window.__wbStrategiesState() : null;
  return { strategy: st && st.strategy, params: st && st.params, strategy2: (window.__wbFxPanel.state() || {}).strategy };
});
console.log(JSON.stringify({ before, clicked, after }));
console.log('LOGS', JSON.stringify(logs.slice(-4)));
await b.close();
