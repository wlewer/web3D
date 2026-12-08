// LOD 微尘期取证：钉水位 + 读材质 uniform + 亮度
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
const SCENE = process.env.SCENE || '园博园拉丁美洲花园';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const logs = [];
p.on('console', m => { const t = m.text(); if (/ERROR|error|compile|POSTER|海报|揭幕|fast-reveal|wb:octree-fx|wb:reveal|wb:points/i.test(t)) logs.push('[' + m.type() + '] ' + t.slice(0, 260)); });
p.on('pageerror', e => logs.push('[pageerror] ' + String(e).slice(0, 200)));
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
// 等交接完成
for (let i = 0; i < 60; i++) {
  const ok = await f.evaluate(() => !!(window.__wbOctreeFx && window.__wbOctreeFx.state && window.__wbOctreeFx.state().released)).catch(() => false);
  if (ok) break;
  await p.waitForTimeout(500);
}
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 };
const force = async () => { try { await f.evaluate(() => new Promise((res) => { const app = getApplication(); let k = 0; const tick = () => { app.renderNextFrame = true; if (++k < 8) requestAnimationFrame(tick); else setTimeout(res, 120); }; requestAnimationFrame(tick); })); } catch (e) { } };
const lumaOf = (buf) => { const png = PNG.sync.read(buf); let s = 0, n = 0, hit = 0; for (let y = 0; y < png.height; y += 4) for (let x = 0; x < png.width; x += 4) { const i = (png.width * y + x) << 2; const l = 0.2126 * png.data[i] + 0.7152 * png.data[i + 1] + 0.0722 * png.data[i + 2]; s += l; n++; if (l > 12) hit++; } return { luma: +(s / n).toFixed(1), lit: +(hit / n).toFixed(3) }; };
const inspect = async () => f.evaluate(() => {
  const out = {};
  out.mod = {
    points: !!(window.__wbPoints), skel: !!(window.__wbSkeleton), octree: !!(window.__wbOctreeFx)
  };
  try { out.pointsState = window.__wbPoints && window.__wbPoints.state ? window.__wbPoints.state() : null; } catch (e) { out.pointsState = String(e); }
  const app = getApplication();
  const comp = app.root.findComponents('render');
  out.mats = [];
  for (const rc of comp) for (const mi of (rc.meshInstances || [])) {
    const mat = mi.material; if (!mat || !mat.getParameter) continue;
    const keys = ['wbFxOn', 'wbRevealK', 'wbSkeleton', 'wbSkelScale', 'wbColorMix', 'wbTone', 'wbDustCap', 'wbDustPx', 'wbFxMode'];
    const o = { name: mat.name };
    for (const k of keys) { try { const v = mat.getParameter(k); if (v !== undefined && v !== null) o[k] = (typeof v === 'number' ? +v.toFixed(3) : v); } catch (e) { } }
    out.mats.push(o);
    if (out.mats.length >= 4) break;
  }
  const cam = app.root.findComponents('camera')[0];
  out.cam = cam && cam.camera ? { fov: cam.camera.fov, near: cam.camera.nearClip, far: cam.camera.farClip } : null;
  return out;
});
for (const pr of [0.35, 0.5, 0.7, 0.9, 0.95]) {
  try { await f.evaluate((v) => window.__wbOctreeFx.setProgress(v), pr); } catch (e) { console.log('setProgress fail', String(e)); }
  await p.waitForTimeout(700); await force();
  const buf = await p.screenshot({ clip });
  await p.screenshot({ path: `scripts/_pin-${pr}.png`, clip });
  const st = await f.evaluate(() => { const s = window.__wbOctreeFx.state(); return { ph: s.phase, p: +s.progress.toFixed(2), tone: +s.tone.toFixed(2), sk: +s.skelScale.toFixed(2), cm: +s.colorMix.toFixed(2) }; }).catch(e => ({ err: String(e).slice(0, 80) }));
  console.log('pin=' + pr, JSON.stringify(lumaOf(buf)), JSON.stringify(st));
}
console.log('INSPECT', JSON.stringify(await inspect(), null, 1));
console.log('LOGS');
for (const l of logs.slice(0, 40)) console.log(l);
await b.close();
