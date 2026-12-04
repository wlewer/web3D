// m36 重新取景：真实点击 #wb-view-hint，校验 reframed/fit/相机位移/提示消失
// 用法：SCENE=园博园文莱花园 node scripts/_probe-viewhint-click.mjs
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '园博园文莱花园';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 140)));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 16 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  if (!card) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(700); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(150); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
const readHint = () => f.evaluate(() => {
  try {
    var s = window.__wbViewHint ? window.__wbViewHint.state() : null;
    var el = document.getElementById('wb-view-hint');
    var cam = (typeof getApplication === 'function' && getApplication()) ? getApplication().root.findComponents('camera')[0] : null;
    var pos = (cam && cam.entity) ? cam.entity.getPosition() : null;
    return { s: s, hintVisible: !!(el && el.style.display !== 'none'), pos: pos ? [+pos.x.toFixed(2), +pos.y.toFixed(2), +pos.z.toFixed(2)] : null };
  } catch (e) { return { err: String(e).slice(0, 100) }; }
}).catch(() => null);
let st = null;
for (let i = 0; i < 120; i++) {
  await p.waitForTimeout(500);
  st = await readHint();
  if (st && st.s && st.s.hinted) break;
}
console.log('BEFORE', JSON.stringify(st));
if (!st || !st.s || !st.s.hinted) { console.log('FAIL NO_HINT'); await b.close(); process.exit(1); }
await f.evaluate(() => { var el = document.getElementById('wb-view-hint'); if (el) el.click(); });
await p.waitForTimeout(2500);
const after = await readHint();
console.log('AFTER', JSON.stringify(after));
console.log('ERRS', JSON.stringify(errs.slice(0, 2)));
let dist = null;
if (after && after.s && after.s.fit && after.pos) dist = +Math.hypot(after.pos[0] - after.s.fit.C[0], after.pos[1] - after.s.fit.C[1], after.pos[2] - after.s.fit.C[2]).toFixed(1);
console.log('DIST_TO_FIT_CENTER', dist, 'FIT_D', after && after.s && after.s.fit ? after.s.fit.d : null);
const ok = after && after.s && after.s.reframed === true && after.s.fit && after.hintVisible === false
  && after.pos && st.pos && (after.pos[0] !== st.pos[0] || after.pos[1] !== st.pos[1] || after.pos[2] !== st.pos[2])
  && dist != null && Math.abs(dist - after.s.fit.d) < 1.0
  && errs.length === 0;
console.log(ok ? 'PASS' : 'FAIL');
await b.close();
process.exit(ok ? 0 : 1);
