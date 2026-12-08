// LOD 路线：海报→模型衔接观测（分时截图 + 状态）
import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '深圳北站';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const logs = [];
p.on('console', m => { const t = m.text(); if (/shader|ERROR|error|黑|衔接|handoff|wb:reveal|wb:octree|wb:stage|wb:postfx/i.test(t)) logs.push('[' + m.type() + '] ' + t.slice(0, 300)); });
p.on('pageerror', e => logs.push('[pageerror] ' + String(e).slice(0, 300)));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4000);
let card = null;
for (let i = 0; i < 25 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) {
    if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  }
  if (!card) { await p.locator('text=/下一页|>/').last().click().catch(() => {}); await p.waitForTimeout(1200); }
}
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(1); }
const t0 = Date.now();
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find(fr => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_VIEWER_FRAME'); await b.close(); process.exit(1); }
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 };
const state = async () => {
  try {
    return await f.evaluate(() => {
      const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
      const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
      const app = (typeof getApplication === 'function') ? getApplication() : null;
      const cam = app && app.root.findComponents('camera')[0];
      const pos = cam && cam.entity ? cam.entity.getPosition() : null;
      const splats = oc && oc.count;
      return { oc: oc && { phase: oc.phase, prog: oc.progress, cm: oc.colorMix, sk: oc.skelScale, count: oc.count, mode: oc.mode }, sk: sk && { phase: sk.phase, prog: sk.progress }, pos: pos && [pos.x, pos.y, pos.z].map(v => +v.toFixed(2)), fov: cam && cam.camera && cam.camera.fov };
    });
  } catch (e) { return { err: String(e).slice(0, 120) }; }
};
const marks = [800, 2500, 6000, 12000, 20000];
let last = 0;
for (const t of marks) {
  const wait = t - (Date.now() - t0);
  if (wait > 0) await p.waitForTimeout(wait);
  await p.screenshot({ path: `scripts/_lod-${t}ms.png`, clip });
  console.log('t=' + t, JSON.stringify(await state()));
}
console.log('LOGS');
for (const l of logs.slice(0, 60)) console.log(l);
await b.close();
