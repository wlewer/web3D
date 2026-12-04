import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '卓别林雕像';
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
let phase = '';
for (let i = 0; i < 400; i++) {
  await p.waitForTimeout(120);
  try {
    const st = await f.evaluate(() => {
      const s = (window.__wbOctreeFx && window.__wbOctreeFx.state && window.__wbOctreeFx.state())
        || (window.__wbSkeleton && window.__wbSkeleton.state && window.__wbSkeleton.state());
      return s ? s.phase : '';
    });
    if (st) { phase = st; if (st === 'L4') break; }
  } catch { /* busy */ }
}
await p.waitForTimeout(1200);
const info = await f.evaluate(() => {
  const app = getApplication();
  const d = app.graphicsDevice;
  const c = (app.root.findComponents('camera') || [])[0];
  const cam = c && c.camera;
  const pass0 = c && c.framePasses && c.framePasses[0];
  const sr = app.scene && app.scene.rendering;
  return {
    phase: (window.__wbOctreeFx && window.__wbOctreeFx.state && window.__wbOctreeFx.state() || {}).phase,
    webgpu: !!d.isWebGPU,
    pass0Name: pass0 && pass0.constructor && pass0.constructor.name,
    pass0Keys: pass0 ? Object.keys(pass0).slice(0, 24) : null,
    camRendering: cam && cam.rendering ? Object.keys(cam.rendering) : null,
    gamma: cam && cam.shaderParams ? cam.shaderParams.gammaCorrection : null,
    tone: cam ? cam.toneMapping : null,
    sceneTone: sr ? sr.toneMapping : 'n/a',
    sceneRenderingKeys: sr ? Object.keys(sr) : null,
    layers: cam && cam.layers ? cam.layers.map((l) => l.id) : null,
    srgbRT: cam && cam.shaderParams ? cam.shaderParams.srgbRenderTarget : null,
    fog: cam && cam.shaderParams ? cam.shaderParams.fog : null
  };
});
console.log('RENDER', JSON.stringify(info));
console.log('LOGS', JSON.stringify(logs.slice(0, 6)));
await b.close();
