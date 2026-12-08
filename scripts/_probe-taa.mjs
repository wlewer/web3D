import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '卓别林雕像';
const TAG = process.env.TAG || 'taa';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const logs = [];
p.on('pageerror', (e) => logs.push('pageerror: ' + e.message));
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
await p.mouse.move(650, 450);
let card = null;
for (let i = 0; i < 16 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) {
    if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  }
  if (!card) { await p.mouse.wheel(0, 4000); await p.waitForTimeout(1200); }
}
if (!card) { console.log('NO_CARD'); process.exit(1); }
await card.click();
let f = null;
for (let i = 0; i < 120 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_VIEWER_FRAME'); process.exit(1); }
f.on('console', (m) => { if (m.type() === 'error') logs.push('console: ' + m.text().slice(0, 180)); });
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 };
for (let i = 0; i < 400; i++) {
  await p.waitForTimeout(120);
  try {
    const ph = await f.evaluate(() => {
      const s = (window.__wbOctreeFx && window.__wbOctreeFx.state && window.__wbOctreeFx.state())
        || (window.__wbSkeleton && window.__wbSkeleton.state && window.__wbSkeleton.state());
      return s ? s.phase : '';
    });
    if (ph === 'L4') break;
  } catch { /* busy */ }
}
await p.waitForTimeout(1500);

const renderN = (n) => f.evaluate((N) => new Promise((res) => {
  const app = getApplication();
  let k = 0;
  const tick = () => { app.renderNextFrame = true; if (++k < N) requestAnimationFrame(tick); else setTimeout(res, 150); };
  requestAnimationFrame(tick);
}), n);
const perf = async (label) => {
  const r = await f.evaluate(() => new Promise((res) => {
    const app = getApplication();
    let n = 0, frames = 0;
    const t0 = performance.now();
    const onEnd = () => { frames++; };
    app.on('frameend', onEnd);
    const drive = () => {
      app.renderNextFrame = true;
      if (++n < 90) requestAnimationFrame(drive);
      else setTimeout(() => { app.off('frameend', onEnd); const ms = performance.now() - t0; res({ frames, perFrame: frames ? +(ms / frames).toFixed(2) : null }); }, 150);
    };
    requestAnimationFrame(drive);
  }));
  console.log('PERF', label, JSON.stringify(r));
};

const cfGet = () => f.evaluate(() => {
  const app = getApplication();
  const comp = (app.root.findComponents('camera') || [])[0];
  const pass = comp && comp.framePasses && comp.framePasses[0];
  const cf = pass && pass.cameraFrame;
  window.__cfTaa = cf || null;
  return cf ? { taa: cf.taa.enabled, jitter: cf.taa.jitter } : null;
});
console.log('BASE', JSON.stringify(await cfGet()));

await renderN(10);
await p.screenshot({ path: `scripts/_${TAG}-A-off.png`, clip });
await perf('taa-off');

const on = await f.evaluate(() => {
  try { window.__cfTaa.taa.enabled = true; window.__cfTaa.taa.jitter = 1; window.__cfTaa.update(); return { ok: true }; }
  catch (e) { return { ok: false, why: String(e && e.message) }; }
});
console.log('TAA_ON', JSON.stringify(on));
await p.waitForTimeout(1200);
await renderN(40);
await p.screenshot({ path: `scripts/_${TAG}-B-on.png`, clip });
await perf('taa-on');

await f.evaluate(() => { window.__cfTaa.taa.enabled = false; window.__cfTaa.update(); });
await renderN(10);
await p.screenshot({ path: `scripts/_${TAG}-C-restored.png`, clip });
console.log('LOGS', JSON.stringify(logs.slice(0, 6)));
await b.close();
