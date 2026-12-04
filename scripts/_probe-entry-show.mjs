// ?wbentry=1 入场自动演出验收：进入即 L1 → L4（不调用 replay），逐层截图 + 时长
// 用法：SCENE=雅鹿展台 DUR=8 node scripts/_probe-entry-show.mjs
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '雅鹿展台';
const DUR = process.env.DUR || '8';
const TAG = process.env.TAG || 'entry';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
await ctx.addInitScript((d) => { try { localStorage.setItem('wb:fxdur', d); } catch (e) { } }, DUR);
const p = await ctx.newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
await p.goto('http://localhost:5173/showcase?wbentry=1', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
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
const box = await p.locator('iframe').last().boundingBox();
const clip = box ? { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 } : undefined;
const phase = () => f.evaluate(() => {
  try {
    const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
    const st = (oc && oc.phase) ? oc : sk;
    return st ? { ph: st.phase, count: st.count, dur: st.durTotalMs } : null;
  } catch (e) { return null; }
}).catch(() => null);

const t0 = Date.now();
const first = {}, shots = {};
let prev = '', seq = [];
for (let i = 0; i < 400; i++) {
  await p.waitForTimeout(120);
  const s = await phase();
  if (!s || !s.ph || !['L1', 'L2', 'L3', 'L4'].includes(s.ph)) continue;
  const t = +((Date.now() - t0) / 1000).toFixed(2);
  if (!first[s.ph]) {
    first[s.ph] = t;
    seq.push(s.ph);
    if (clip) { shots[s.ph] = `scripts/_entry-${TAG}-${s.ph}.png`; await p.screenshot({ path: shots[s.ph], clip }); }
  }
  if (s.ph !== prev) { console.log('T ' + t + 's → ' + s.ph); prev = s.ph; }
  if (s.ph === 'L4' && t > (first.L4 || 0) + 1.5) break;
}
const show = (first.L1 != null && first.L4 != null) ? +(first.L4 - first.L1).toFixed(2) : null;
console.log('ENTRY_TIMELINE', JSON.stringify(first), 'SEQ', seq.join('>'), 'SHOW_SECONDS', show);
console.log('SHOTS', JSON.stringify(shots), 'ERRS', JSON.stringify(errs.slice(0, 2)));
const okSeq = seq[0] === 'L1' && seq.includes('L2') && seq.includes('L3') && seq.includes('L4');
const okLen = show !== null && show <= 9.6;
console.log((okSeq && okLen && errs.length === 0) ? 'PASS' : 'FAIL');
await b.close();
process.exit((okSeq && okLen && errs.length === 0) ? 0 : 1);
