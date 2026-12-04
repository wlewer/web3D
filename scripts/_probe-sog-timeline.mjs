// SOG/quad 路线：分时状态 + 强制出帧截图 + 亮度（验证编译修复后是否真上屏）
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
const SCENE = process.env.SCENE || '雅鹿展台';
const DUR = Number(process.env.DUR || 30);
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const logs = [];
p.on('console', m => { const t = m.text(); if (/ERROR|error|编译|compile|显形|overlay|wb:reveal|wb:points|wb:octree-fx|POSTER|海报|揭幕|fast-reveal/i.test(t)) logs.push('[' + m.type() + '] ' + t.slice(0, 260)); });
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
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 };
const lumaOf = (buf) => { const png = PNG.sync.read(buf); let s = 0, n = 0, hit = 0; for (let y = 0; y < png.height; y += 4) for (let x = 0; x < png.width; x += 4) { const i = (png.width * y + x) << 2; const l = 0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2]; s += l; n++; if (l > 12) hit++; } return { luma: +(s / n).toFixed(1), lit: +(hit / n).toFixed(3) }; };
const force = async () => { try { await f.evaluate(() => new Promise((res) => { const app = getApplication(); let k = 0; const tick = () => { app.renderNextFrame = true; if (++k < 8) requestAnimationFrame(tick); else setTimeout(res, 120); }; requestAnimationFrame(tick); })); } catch (e) { } };
for (let t = 1000; t <= DUR * 1000; t += 2000) {
  const wait = t - (Date.now() - t0);
  if (wait > 0) await p.waitForTimeout(wait);
  let st = null;
  try {
    st = await f.evaluate(() => {
      const s = (window.__wbSkeleton && window.__wbSkeleton.state) ? window.__wbSkeleton.state() : null;
      const r = (window.__wbReveal && window.__wbReveal.state) ? window.__wbReveal.state() : null;
      const pt = (window.__wbPoints && window.__wbPoints.state) ? window.__wbPoints.state() : null;
      return { sk: s && { ph: s.phase, p: +Number(s.progress || 0).toFixed(2), cm: +Number(s.colorMix || 0).toFixed(2), skel: +Number(s.skelScale || 0).toFixed(2) }, rv: r && { k: r.revealK, done: r.done, cnt: r.count }, pt: pt && { active: pt.active, reason: pt.reason, alpha: pt.alpha } };
    });
  } catch (e) { st = { err: String(e).slice(0, 80) }; }
  await force();
  const buf = await p.screenshot({ clip });
  if (t % 4000 === 0) await p.screenshot({ path: `scripts/_sog-tl-${t / 1000}s.png`, clip });
  console.log('t=' + (t / 1000) + 's', JSON.stringify(lumaOf(buf)), JSON.stringify(st));
}
console.log('LOGS');
for (const l of logs.slice(0, 40)) console.log(l);
await b.close();
