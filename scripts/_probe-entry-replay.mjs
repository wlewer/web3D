// 手动重播验证：进入满态直出后，replay() 仍从 L1 演出到 L4（两种路线）
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
const SCENE = process.env.SCENE || '雅鹿展台';
const MODE = process.env.MODE || 'sog';   // sog | lod
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const logs = [];
p.on('console', m => { const t = m.text(); if (/ERROR|compile|replay|重播|wb:reveal|wb:skeleton|wb:octree-fx/i.test(t)) logs.push('[' + m.type() + '] ' + t.slice(0, 220)); });
p.on('pageerror', e => logs.push('[pageerror] ' + String(e).slice(0, 180)));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
let card = null;
for (const c of await p.locator('.showcase-card').all()) { if ((await c.innerText()).includes(SCENE)) { card = c; break; } }
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(1); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find(fr => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_VIEWER_FRAME'); await b.close(); process.exit(1); }
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 };
const lumaOf = (buf) => { const png = PNG.sync.read(buf); let s = 0, n = 0, hit = 0; for (let y = 0; y < png.height; y += 4) for (let x = 0; x < png.width; x += 4) { const i = (png.width * y + x) << 2; const l = 0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2]; s += l; n++; if (l > 12) hit++; } return { luma: +(s / n).toFixed(1), lit: +(hit / n).toFixed(3) }; };
const force = async () => { try { await f.evaluate(() => new Promise((res) => { const app = getApplication(); let k = 0; const tick = () => { app.renderNextFrame = true; if (++k < 6) requestAnimationFrame(tick); else setTimeout(res, 100); }; requestAnimationFrame(tick); })); } catch (e) { } };
const st = async () => f.evaluate((m) => {
  const cls = document.body.className;
  const pfx = window.__wbPostFx && window.__wbPostFx.state ? window.__wbPostFx.state().active : null;
  if (m === 'lod') { const s = window.__wbOctreeFx.state(); return { ph: s.phase, p: +s.progress.toFixed(2), sk: +s.skelScale.toFixed(2), cm: +s.colorMix.toFixed(2), run: s.playing, cls, pfx }; }
  const s = window.__wbSkeleton.state(); return { ph: s.phase, sk: +s.skelScale.toFixed(2), cm: +s.colorMix.toFixed(2), done: s.done, cls, pfx };
}, MODE).catch((e) => ({ err: String(e).slice(0, 80) }));
await p.waitForTimeout(9000);   // 等进入满态
await force();
console.log('ENTRY', JSON.stringify(lumaOf(await p.screenshot({ clip }))), JSON.stringify(await st()));
if (process.env.SKIP_REPLAY) { console.log('SKIP_REPLAY'); await b.close(); process.exit(0); }
const fired = await f.evaluate((m) => {
  if (m === 'lod') { try { window.__wbOctreeFx.auto(); return 'auto'; } catch (e) { return String(e); } }
  try { return window.__wbSkeleton.replay() ? 'replay' : 'replay-false'; } catch (e) { return String(e); }
}, MODE).catch((e) => String(e));
console.log('REPLAY', fired);
const seen = {};
for (let i = 0; i < 70; i++) {
  await p.waitForTimeout(400);
  const s = await st();
  if (!s || !s.ph) continue;
  if (!seen[s.ph]) { seen[s.ph] = 1; await force(); console.log('PHASE', s.ph, JSON.stringify(lumaOf(await p.screenshot({ clip }))), JSON.stringify(s)); }
  if (s.ph === 'L4' && seen.L4) break;
}
console.log('SEEN', JSON.stringify(seen));
console.log('LOGS');
for (const l of logs.slice(0, 25)) console.log(l);
await b.close();
