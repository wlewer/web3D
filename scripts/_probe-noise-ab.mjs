// 噪点 A/B：四层渲染（正常入口，等到 L4） vs 同引擎 wb=direct（无四层注入）
// 用法：SCENE=乐高-霸王龙 CONTENT=/static-models/supersplat/a39abad1/meta.json node scripts/_probe-noise-ab.mjs
import { chromium } from 'playwright';
import fs from 'node:fs';

const SCENE = process.env.SCENE || '乐高-霸王龙';
const CONTENT = process.env.CONTENT || '/static-models/supersplat/a39abad1/meta.json';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
const p = await ctx.newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 18 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  if (!card) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(700); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(150); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
const state = () => f.evaluate(() => {
  try {
    const sk = window.__wbSkeleton ? window.__wbSkeleton.state() : null;
    const ph = window.__wbPhase || null;
    return sk ? { phase: sk.phase, count: sk.count, tone: sk.tone, colorMix: sk.colorMix, skelScale: sk.skelScale, revealK: ph ? ph.revealK : null } : null;
  } catch (e) { return null; }
}).catch(() => null);
let st = null, phase = '';
for (let i = 0; i < 80; i++) {
  await p.waitForTimeout(500);
  st = await state();
  phase = (st && st.phase) || '';
  if (phase === 'L4') break;
}
await p.waitForTimeout(3000);
st = await state();
const box = await p.locator('iframe').last().boundingBox();
if (box) fs.writeFileSync('scripts/_noise-reveal.png', await p.screenshot({ clip: { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 } }));
const cam = await f.evaluate(() => { try { return new URLSearchParams(location.search).get('camera'); } catch (e) { return null; } }).catch(() => null);
const content = await f.evaluate(() => { try { return new URLSearchParams(location.search).get('content'); } catch (e) { return null; } }).catch(() => null);
console.log('REVEAL_STATE', JSON.stringify(st), 'PHASE', phase, 'CAM', !!cam, 'CONTENT', content);
await p.close();
// 同引擎 direct（无四层注入）：复用同一 content + camera，保证同机位
const q = await ctx.newPage();
let url = 'http://localhost:8000/app/supersplat-viewer26/index.html?content=' + encodeURIComponent(content || CONTENT) + '&noui=true&wb=direct';
if (cam) url += '&camera=' + encodeURIComponent(cam);
await q.goto(url, { waitUntil: 'domcontentloaded' });
await q.waitForTimeout(20000);
fs.writeFileSync('scripts/_noise-direct.png', await q.screenshot());
console.log('DIRECT_DONE');
await b.close();
