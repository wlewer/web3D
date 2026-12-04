// 海报揭除后 L1 瞬间取证（判断「轮廓颗粒感」是否真实可见）
import { chromium } from 'playwright';
const NAME = process.argv[2] || '车八岭自然保护区';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
let card = null;
for (let i = 0; i < 90 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) {
    const t = await c.locator('.showcase-card-title-overlay').first().getAttribute('title').catch(() => null) || await c.innerText().catch(() => '');
    if ((t || '').includes(NAME)) { card = c; break; }
  }
  if (!card) {
    await p.evaluate(() => { const el = document.querySelector('.app-main') || document.querySelector('main'); if (el) { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); } }).catch(() => {});
    await p.mouse.wheel(0, 4000); await p.waitForTimeout(700);
  }
}
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(1); }
await card.dispatchEvent('click');
let f = null;
for (let i = 0; i < 400 && !f; i++) { await p.waitForTimeout(100); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
const clipBox = async () => await p.locator('.sg-modal-viewer').last().boundingBox();
// 等海报开始淡出（opacity<1 或 DOM 摘除）
let liftAt = 0;
for (let i = 0; i < 400; i++) {
  await p.waitForTimeout(100);
  const o = await p.evaluate(() => {
    const el = [...document.querySelectorAll('.sg-modal-poster')].find((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; });
    if (!el) return null;
    return +(getComputedStyle(el).opacity || 1);
  }).catch(() => null);
  if (o == null || o < 1) { liftAt = Date.now(); break; }
}
const shots = [];
const take = async (tag) => {
  const clip = await clipBox(); if (!clip) return;
  const ph = await f.evaluate(() => { const s = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null; return s && s.phase; }).catch(() => null);
  await p.screenshot({ clip, path: `scripts/_phase-${NAME}-${tag}.png` });
  shots.push({ tag, ph, t: Math.round((Date.now() - liftAt) / 100) / 10 });
};
await p.waitForTimeout(250); await take('lift+0.25s');
await p.waitForTimeout(700); await take('lift+0.95s');
await p.waitForTimeout(1500); await take('lift+2.45s');
console.log(JSON.stringify(shots));
await b.close();
