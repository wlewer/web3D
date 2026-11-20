import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '卓别林雕像';
const TAG = process.env.TAG || 'postfx';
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
await p.waitForTimeout(1500);

const info = await f.evaluate(() => {
  const app = getApplication();
  const d = app.graphicsDevice;
  const comps = app.root.findComponents('camera') || [];
  const c = comps[0];
  return {
    cfg: !!window.__wbStageLook,
    webgpu: !!d.isWebGPU,
    dev: d.width + 'x' + d.height,
    cams: comps.length,
    framePasses: c && c.framePasses ? c.framePasses.length : -1,
    cameraFrame: typeof CameraFrame,
    bloomRef: typeof BloomEffect !== 'undefined',
    maxSamples: d.maxSamples,
    srgb: !!d.isWebGPU ? 'n/a' : (d.getRenderTarget ? 'webgl2' : '?')
  };
});
console.log('INFO', JSON.stringify(info));

const perf = async (label) => {
  const r = await f.evaluate(() => new Promise((res) => {
    const app = getApplication();
    let n = 0, frames = 0;
    const t0 = performance.now();
    const onEnd = () => { frames++; };
    app.on('frameend', onEnd);
    const drive = () => {
      app.renderNextFrame = true;
      n++;
      if (n < 90) requestAnimationFrame(drive);
      else {
        setTimeout(() => {
          app.off('frameend', onEnd);
          res({ wallMs: +(performance.now() - t0).toFixed(0), frames, perFrame: frames ? +((performance.now() - t0) / frames).toFixed(2) : null });
        }, 120);
      }
    };
    requestAnimationFrame(drive);
  }));
  console.log('PERF', label, JSON.stringify(r));
  return r;
};

await p.screenshot({ path: `scripts/_${TAG}-A-base.png`, clip });
await perf('base');

const created = await f.evaluate(() => {
  try {
    const app = getApplication();
    const comp = (app.root.findComponents('camera') || [])[0];
    if (!comp) return { ok: false, why: 'no-camera-component' };
    if (typeof CameraFrame !== 'function') return { ok: false, why: 'CameraFrame-missing' };
    const cf = new CameraFrame(app, comp);
    cf.bloom.intensity = 0.45;
    cf.bloom.blurLevel = 16;
    cf.grading.enabled = true;
    cf.grading.contrast = 1.12;
    cf.grading.saturation = 1.08;
    cf.vignette.intensity = 0.25;
    cf.vignette.inner = 0.55;
    cf.vignette.outer = 1.0;
    window.__cfx = cf;
    return { ok: true };
  } catch (e) { return { ok: false, why: String(e && e.message) }; }
});
console.log('CREATE', JSON.stringify(created));
await p.waitForTimeout(2500);
await p.screenshot({ path: `scripts/_${TAG}-B-postfx.png`, clip });
await perf('postfx');

const restored = await f.evaluate(() => {
  try { if (window.__cfx) { window.__cfx.enabled = false; window.__cfx = null; } return { ok: true }; }
  catch (e) { return { ok: false, why: String(e && e.message) }; }
});
console.log('RESTORE', JSON.stringify(restored));
await p.waitForTimeout(1500);
await p.screenshot({ path: `scripts/_${TAG}-C-restored.png`, clip });
await perf('restored');
console.log('LOGS', JSON.stringify(logs.slice(0, 8)));
await b.close();
