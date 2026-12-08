// 父页 URL ?wbdur=8 → iframe 时长真源（showcase 实际传参路径；不走 localStorage）
// 用法：SCENE=雅鹿展台 node scripts/_probe-parent-dur.mjs
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '雅鹿展台';
const WANT = process.env.WANT || '8';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
await ctx.addInitScript(() => { try { localStorage.removeItem('wb:fxdur'); } catch (e) { } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
await p.goto('http://localhost:5173/showcase?wbdur=' + WANT, { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 14 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  if (!card) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(700); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(150); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
let s = null;
for (let i = 0; i < 120 && !(s && s.skDur > 0); i++) {
  await p.waitForTimeout(250);
  s = await f.evaluate(() => {
    try {
      var sk = window.__wbSkeleton ? window.__wbSkeleton.state() : null;
      var core = (window.__wbCore && window.__wbCore.wbResolveDurSec) ? window.__wbCore.wbResolveDurSec() : -1;
      return { core: core, skDur: sk && sk.durTotalMs, ownSearch: location.search.indexOf('wbdur=') >= 0, ls: (function () { try { return localStorage.getItem('wb:fxdur'); } catch (e) { return null; } })() };
    } catch (e) { return null; }
  }).catch(() => null);
}
console.log('STATE', JSON.stringify(s), 'ERRS', JSON.stringify(errs.slice(0, 2)));
const ok = s && s.core === Number(WANT) && s.skDur === Number(WANT) * 1000 && s.ownSearch === false && s.ls === null && errs.length === 0;
console.log(ok ? 'PASS' : 'FAIL');
await b.close();
process.exit(ok ? 0 : 1);
