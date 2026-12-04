// 非 LOD「加载中点重播」：数据/首帧未就绪时应排队，首帧后自动开演，且按 8s 完成
import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '雅鹿展台';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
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
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(120); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
// 尽早调用 setDuration(8)+replay（此时多半 count=0 / 未上屏）
let early = null;
for (let i = 0; i < 150 && !early; i++) {
  await p.waitForTimeout(100);
  early = await f.evaluate(() => {
    try {
      const sk = window.__wbSkeleton;
      if (!sk || typeof sk.replay !== 'function') return null;
      const st = sk.state();
      if (typeof sk.setDuration === 'function') sk.setDuration(8);
      const ok = sk.replay();
      return { count: st.count, contentFrame: st.contentFrame, ok: ok };
    } catch (e) { return null; }
  }).catch(() => null);
}
console.log('EARLY', JSON.stringify(early));
const read = () => f.evaluate(() => { try { const s = window.__wbSkeleton.state(); return { ph: s.phase, count: s.count, frame: s.contentFrame, dur: s.durTotalMs }; } catch (e) { return null; } }).catch(() => null);
const t0 = Date.now();
const first = {}, seq = []; let prev = '';
for (let i = 0; i < 250; i++) {
  await p.waitForTimeout(100);
  const s = await read();
  if (!s || !['L1', 'L2', 'L3', 'L4'].includes(s.ph)) continue;
  const t = +((Date.now() - t0) / 1000).toFixed(2);
  if (!first[s.ph]) { first[s.ph] = t; seq.push(s.ph); }
  if (s.ph !== prev) { console.log('T', t, '→', s.ph, 'count=', s.count, 'frame=', s.frame, 'dur=', s.dur); prev = s.ph; }
  if (s.ph === 'L4' && t > (first.L4 || 0) + 1.5) break;
}
const show = (first.L1 != null && first.L4 != null) ? +(first.L4 - first.L1).toFixed(2) : null;
console.log('PENDING_RESULT', JSON.stringify({ early, first, seq: seq.join('>'), show, errs: errs.slice(0, 2) }));
const deferred = !!(early && (!early.count || early.contentFrame === false) && early.ok === true);
const ok = deferred && seq[0] === 'L1' && seq.includes('L2') && seq.includes('L3') && seq.includes('L4') && show != null && show <= 9.5 && errs.length === 0;
console.log(ok ? 'PASS' : 'FAIL');
await b.close();
process.exit(ok ? 0 : 1);
