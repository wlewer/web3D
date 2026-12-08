// LOD 路线时间线：每秒状态 + 画面亮度（定位黑屏发生时刻与对应相位）
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
const SCENE = process.env.SCENE || '园博园拉丁美洲花园';
const DUR = Number(process.env.DUR || 60);
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const logs = [];
p.on('console', m => { const t = m.text(); if (/ERROR|error|编译|黑屏|hbb|handoff|揭幕|海报|fast-reveal|wb:octree-fx|wb:reveal/i.test(t)) logs.push('[' + m.type() + '] ' + t.slice(0, 260)); });
p.on('pageerror', e => logs.push('[pageerror] ' + String(e).slice(0, 200)));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
let card = null;
for (const c of await p.locator('.showcase-card').all()) { if ((await c.innerText()).includes(SCENE)) { card = c; break; } }
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(1); }
const t0 = Date.now();
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find(fr => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_VIEWER_FRAME'); await b.close(); process.exit(1); }
try { console.log('IFRAME_SRC', await f.evaluate(() => location.href).then((s) => s.slice(0, 400))); } catch (e) { }
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 };
let prev = '';
for (let t = 1000; t <= DUR * 1000; t += 1000) {
  const wait = t - (Date.now() - t0);
  if (wait > 0) await p.waitForTimeout(wait);
  let st = null;
  try {
    st = await f.evaluate(() => {
      const s = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
      return s ? { ph: s.phase, p: +Number(s.progress || 0).toFixed(2), tone: +Number(s.tone || 0).toFixed(2), sk: +Number(s.skelScale || 0).toFixed(2), cm: +Number(s.colorMix || 0).toFixed(2), el: s.elapsed, cnt: s.count, rel: s.released, run: s.playing } : null;
    });
    st = st || {};
    try {
      const cam = await f.evaluate(() => {
        const app = getApplication();
        const c = app.root.findComponents('camera')[0];
        const p = c && c.entity ? c.entity.getPosition() : null;
        return p ? { pos: [p.x, p.y, p.z].map((v) => +v.toFixed(1)), fov: c.camera ? +c.camera.fov.toFixed(1) : null } : null;
      });
      if (cam) { st.pos = cam.pos; st.fov = cam.fov; }
    } catch (e) { /* ignore */ }
  } catch (e) { st = { err: String(e).slice(0, 80) }; }
  try {
    await f.evaluate(() => new Promise((res) => { const app = getApplication(); let k = 0; const tick = () => { app.renderNextFrame = true; if (++k < 6) requestAnimationFrame(tick); else setTimeout(res, 100); }; requestAnimationFrame(tick); }));
  } catch (e) { /* ignore */ }
  const buf = await p.screenshot({ clip });
  let luma = -1, lit = -1;
  try {
    const png = PNG.sync.read(buf);
    let sum = 0, n = 0, hit = 0;
    for (let y = 0; y < png.height; y += 4) for (let x = 0; x < png.width; x += 4) {
      const i = (png.width * y + x) << 2;
      const l = 0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2];
      sum += l; n++; if (l > 12) hit++;
    }
    luma = +(sum / n).toFixed(1); lit = +(hit / n).toFixed(3);
  } catch (e) { /* ignore */ }
  const key = JSON.stringify(st);
  console.log('t=' + (t / 1000) + 's luma=' + luma + ' lit=' + lit + ' ' + key + (key === prev ? '' : ' *'));
  prev = key;
  if (t % 5000 === 0) await p.screenshot({ path: `scripts/_tl-${t / 1000}s.png`, clip });
}
console.log('LOGS');
for (const l of logs.slice(0, 50)) console.log(l);
await b.close();
