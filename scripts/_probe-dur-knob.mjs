// 面板时长圆钮（用户截图中的 8s）：8→15→30→auto→8 全链路
// 校验：按钮文案、localStorage['wb:fxdur']、m15/m27 的 durTotalMs、m27 的 l1WatchMs
// 用法：SCENE=雅鹿展台 node scripts/_probe-dur-knob.mjs
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '雅鹿展台';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
await ctx.addInitScript(() => { try { localStorage.removeItem('wb:fxdur'); } catch (e) { } });
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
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
// 等面板出现（m24 在引擎就绪后挂载）
let hasKnob = false;
for (let i = 0; i < 200 && !hasKnob; i++) { await p.waitForTimeout(200); hasKnob = await f.evaluate(() => !!document.querySelector('#wb-fx-dur')).catch(() => false); }
console.log('KNOB_PRESENT', hasKnob);
if (!hasKnob) { console.log('FAIL NO_KNOB'); await b.close(); process.exit(1); }

const read = () => f.evaluate(() => {
  const q = (id) => { const e = document.querySelector(id); return e ? e.textContent : null; };
  const ls = (() => { try { return localStorage.getItem('wb:fxdur'); } catch (e) { return null; } })();
  let sk = null, oc = null;
  try { sk = window.__wbSkeleton ? window.__wbSkeleton.state() : null; } catch (e) { }
  try { oc = window.__wbOctreeFx ? window.__wbOctreeFx.state() : null; } catch (e) { }
  return { label: q('#wb-fx-dur'), ls, skDur: sk && sk.durTotalMs, ocDur: oc && oc.durTotalMs, ocL1: oc && oc.l1WatchMs, route: (oc && oc.count > 0) ? 'lod' : 'quad' };
});
const click = () => f.evaluate(() => { const e = document.querySelector('#wb-fx-dur'); if (e) e.click(); });

console.log('INIT', JSON.stringify(await read()));
// L1 平台 = min(3000, 25%×总时长)：8s→2000，15s→3000（3750 被 3s 上限截断），30s→3000，auto→3000
const expect = [[8, '8s', 8000, 2000], [15, '15s', 15000, 3000], [30, '30s', 30000, 3000], [0, 'auto', 0, 3000], [8, '8s', 8000, 2000]];
let fails = 0;
for (const [lsWant, labelWant, durWant, l1Want] of expect) {
  await click();
  await p.waitForTimeout(700);
  const s = await read();
  const okLs = String(lsWant) === String(s.ls);
  const okLabel = s.label === labelWant;
  const okDur = (s.route === 'lod') ? (s.ocDur === durWant) : (s.skDur === durWant);
  const okL1 = (s.route !== 'lod') || (s.ocL1 === l1Want);
  const ok = okLs && okLabel && okDur && okL1;
  if (!ok) fails += 1;
  console.log((ok ? '  ✅ ' : '  ❌ ') + 'ls=' + s.ls + ' label=' + s.label + ' dur=' + (s.route === 'lod' ? s.ocDur : s.skDur) + ' l1=' + s.ocL1 + ' route=' + s.route);
}
console.log('ERRS', JSON.stringify(errs.slice(0, 2)));
console.log(fails === 0 && errs.length === 0 ? 'PASS' : 'FAIL(' + fails + ')');
await b.close();
process.exit(fails === 0 && errs.length === 0 ? 0 : 1);
