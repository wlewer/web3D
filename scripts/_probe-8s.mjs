// 8s 档实测：L1→L4 墙钟时间线 + 每层取样截图（含 CSS）
import { chromium } from 'playwright';
import fs from 'node:fs';

const SCENE = process.env.SCENE || '雅鹿展台';
const TAG = process.env.TAG || '8s';
const DUR = process.env.DUR || '8';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
await ctx.addInitScript((dur) => { try { localStorage.setItem('wb:fxdur', dur); } catch (e) { } }, DUR);
const p = await ctx.newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(6000);
let card = null;
for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(200); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_VIEWER_FRAME'); await b.close(); process.exit(2); }
// 等入口满态
for (let i = 0; i < 80; i++) {
  await p.waitForTimeout(500);
  const ph = await f.evaluate(() => { try { const oc = window.__wbOctreeFx && window.__wbOctreeFx.state(); const s = (oc && oc.phase) ? oc : (window.__wbSkeleton && window.__wbSkeleton.state()); return s ? s.phase : ''; } catch (e) { return ''; } }).catch(() => '');
  if (ph === 'L4') break;
}
const durCfg = await f.evaluate(() => {
  const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
  const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
  return { ocDur: oc && oc.durTotalMs, skDur: sk && sk.durTotalMs };
});
console.log('DUR_CFG', JSON.stringify(durCfg));
// 触发演出
const fired = await f.evaluate(() => {
  try {
    const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    if (oc && oc.count > 0) { window.__wbOctreeFx.auto(); return 'lod'; }
    return window.__wbSkeleton.replay() ? 'quad' : 'none';
  } catch (e) { return 'err'; }
});
console.log('FIRED', fired);
const box = await p.locator('iframe').last().boundingBox();
const clip = box ? { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 } : undefined;
const t0 = Date.now();
const first = {}, last = {}, shots = {};
let prev = '';
for (let i = 0; i < 200; i++) {
  await p.waitForTimeout(100);
  const s = await f.evaluate(() => {
    try {
      const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
      const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
      const st = (oc && oc.phase) ? oc : sk;
      return st ? { ph: st.phase, dur: st.durTotalMs } : null;
    } catch (e) { return null; }
  }).catch(() => null);
  if (!s || !s.ph) continue;
  const t = (Date.now() - t0) / 1000;
  if (!first[s.ph]) { first[s.ph] = t; if (clip) { shots[s.ph] = `scripts/_8s-${TAG}-${s.ph}.png`; await p.screenshot({ path: shots[s.ph], clip }); } }
  last[s.ph] = t;
  if (s.ph !== prev) { console.log('T ' + t.toFixed(2) + 's → ' + s.ph); prev = s.ph; }
  if (s.ph === 'L4' && t > (first.L4 || 0) + 2) break;
}
const total = (first.L4 || 0) - (first.L1 || 0);
console.log('TIMELINE', JSON.stringify(first), 'SHOW_SECONDS', total.toFixed(2));
for (const k of Object.keys(first)) console.log('SEG', k, (last[k] - first[k]).toFixed(2) + 's');
console.log('SHOTS', JSON.stringify(shots));
await b.close();
