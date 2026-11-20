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
  const tick = () => { app.renderNextFrame = true; if (++k < N) requestAnimationFrame(tick); else setTimeout(res, 120); };
  requestAnimationFrame(tick);
}), n);
const bind = () => f.evaluate(() => {
  const app = getApplication();
  const comp = (app.root.findComponents('camera') || [])[0];
  const pass = comp && comp.framePasses && comp.framePasses[0];
  window.__cfr = (pass && pass.cameraFrame) || null;
  return !!window.__cfr;
});
if (!(await bind())) { console.log('NO_CAMERA_FRAME'); process.exit(1); }
const snap = (label) => f.evaluate((L) => {
  const cf = window.__cfr;
  return {
    label: L,
    cls: document.body.className.split(' ').filter((c) => /^wb-l/.test(c)).join(','),
    bloom: cf.bloom.intensity, sharp: cf.rendering.sharpness, vig: cf.vignette.intensity,
    enh: cf.colorEnhance.enabled, dehaze: cf.colorEnhance.dehaze, vibrance: cf.colorEnhance.vibrance,
    hl: cf.colorEnhance.highlights, state: window.__wbPostFx.state()
  };
}, label);
await renderN(8);
console.log('L4', JSON.stringify(await snap('L4')));
await f.evaluate(() => { document.body.classList.remove('wb-l4'); document.body.classList.add('wb-l3'); });
await p.waitForTimeout(400); await renderN(6);
console.log('LEAVE', JSON.stringify(await snap('LEAVE')));
await f.evaluate(() => { document.body.classList.remove('wb-l3'); document.body.classList.add('wb-l4'); });
await p.waitForTimeout(400); await renderN(6);
console.log('BACK', JSON.stringify(await snap('BACK')));
console.log('LOGS', JSON.stringify(logs.slice(0, 6)));
await b.close();
