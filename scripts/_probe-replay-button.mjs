// 真实 UI 路径：点父页 ▶（aria-label="Replay L1 to L4 reveal"）→ 四层演出
// 用法：SCENE=雅鹿展台 DUR=8 node scripts/_probe-replay-button.mjs
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '雅鹿展台';
const DUR = process.env.DUR || '8';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1300, height: 850 } });
await ctx.addInitScript((d) => { try { localStorage.setItem('wb:fxdur', d); } catch (e) { } }, DUR);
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
const phase = () => f.evaluate(() => {
  try {
    const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
    const st = (oc && oc.count > 0 && oc.phase) ? oc : (sk || oc);
    return st ? { ph: st.phase, count: st.count } : null;
  } catch (e) { return null; }
}).catch(() => null);
// 等入口满态 + 海报撤下
for (let i = 0; i < 120; i++) {
  await p.waitForTimeout(250);
  const s = await phase();
  const ps = await p.evaluate(() => {
    const el = document.querySelector('.sg-modal-poster');
    if (!el) return { present: false };
    const cs = getComputedStyle(el);
    return { present: true, op: +Number(cs.opacity).toFixed(3), disp: cs.display };
  }).catch(() => ({ present: true, op: 1 }));
  const gone = !ps.present || ps.op <= 0.02 || ps.disp === 'none';
  if (s && s.ph === 'L4' && gone) break;
}
// ★ 2026-11-21 用户裁决：右上角 ▶ 已删除；重播入口改为面板内的「时长圆钮」#wb-fx-dur
let knob = false;
for (let i = 0; i < 100 && !knob; i++) { await p.waitForTimeout(200); knob = await f.evaluate(() => !!document.querySelector('#wb-fx-dur')).catch(() => false); }
console.log('KNOB', knob);
if (!knob) { console.log('FAIL NO_KNOB'); await b.close(); process.exit(1); }
const t0 = Date.now();
await f.evaluate(() => { const e = document.querySelector('#wb-fx-dur'); if (e) e.click(); });
const first = {}, seq = [];
let prev = '';
const iframeBox = await p.locator('iframe').last().boundingBox();
const clip = iframeBox ? { x: iframeBox.x + 2, y: iframeBox.y + 2, width: iframeBox.width - 4, height: iframeBox.height - 4 } : undefined;
for (let i = 0; i < 400; i++) {
  await p.waitForTimeout(120);
  const s = await phase();
  if (!s || !s.ph || !['L1', 'L2', 'L3', 'L4'].includes(s.ph)) continue;
  const t = +((Date.now() - t0) / 1000).toFixed(2);
  if (!first[s.ph]) { first[s.ph] = t; seq.push(s.ph); if (s.ph === 'L1' && clip) await p.screenshot({ path: 'scripts/_replay-btn-L1.png', clip }); }
  if (s.ph !== prev) { console.log('T ' + t + 's → ' + s.ph); prev = s.ph; }
  if (s.ph === 'L4' && t > (first.L4 || 0) + 1.5) break;
}
const show = (first.L1 != null && first.L4 != null) ? +(first.L4 - first.L1).toFixed(2) : null;
console.log('TIMELINE', JSON.stringify(first), 'SEQ', seq.join('>'), 'SHOW_SECONDS', show, 'ERRS', JSON.stringify(errs.slice(0, 2)));
// 圆钮循环 8→15→30→auto：本探针把 localStorage 预置 8，点一次即 15s，故接受 7~16s
const ok = seq[0] === 'L1' && seq.includes('L2') && seq.includes('L3') && seq.includes('L4') && show != null && show >= 7 && show <= 16 && errs.length === 0;
console.log(ok ? 'PASS' : 'FAIL');
await b.close();
process.exit(ok ? 0 : 1);
