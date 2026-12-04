import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '卓别林雕像';
const TAG = process.env.TAG || 'cfx';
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
      else setTimeout(() => {
        app.off('frameend', onEnd);
        const ms = performance.now() - t0;
        res({ frames, perFrame: frames ? +(ms / frames).toFixed(2) : null });
      }, 120);
    };
    requestAnimationFrame(drive);
  }));
  console.log('PERF', label, JSON.stringify(r));
};

const renderN = async (n) => f.evaluate((N) => new Promise((res) => {
  const app = getApplication();
  let k = 0;
  const tick = () => {
    app.renderNextFrame = true;
    if (++k < N) requestAnimationFrame(tick);
    else setTimeout(res, 120);
  };
  requestAnimationFrame(tick);
}), n);

const snap = async (label, shot) => {
  await f.evaluate(() => { const cf = window.__cfTune; if (cf) cf.update(); });
  await renderN(8);                 // 按需渲染：必须强制出帧，否则截图还是旧参数画面
  await p.waitForTimeout(250);
  if (shot) await p.screenshot({ path: `scripts/_${TAG}-${label}.png`, clip });
  await perf(label);
};

const base = await f.evaluate(() => {
  const app = getApplication();
  const comp = (app.root.findComponents('camera') || [])[0];
  const pass = comp && comp.framePasses && comp.framePasses[0];
  const cf = pass && pass.cameraFrame;
  window.__cfTune = cf || null;
  if (!cf) return { ok: false };
  return {
    ok: true,
    tone: cf.rendering.toneMapping,
    sharp: cf.rendering.sharpness,
    bloom: cf.bloom.intensity,
    grade: { e: cf.grading.enabled, c: cf.grading.contrast, s: cf.grading.saturation, b: cf.grading.brightness },
    vig: cf.vignette.intensity,
    dof: cf.dof.enabled
  };
});
console.log('BASE', JSON.stringify(base));
await snap('A-base', true);

await f.evaluate(() => {
  const cf = window.__cfTune;
  cf.rendering.toneMapping = 3;          // ACES
  cf.rendering.sharpness = 0.5;
  cf.bloom.intensity = 0.35;
  cf.bloom.blurLevel = 2;
  cf.grading.enabled = true;
  cf.grading.brightness = 0.99;
  cf.grading.contrast = 1.12;
  cf.grading.saturation = 1.14;
  cf.grading.tint = cf.grading.tint.constructor ? cf.grading.tint : cf.grading.tint;
  cf.vignette.intensity = 0.2;
  cf.vignette.inner = 0.45;
  cf.vignette.outer = 0.95;
});
await snap('B-tuned', true);

await f.evaluate(() => { window.__cfTune.rendering.toneMapping = 5; }); // NEUTRAL
await snap('C-neutral', true);

await f.evaluate(() => {
  const cf = window.__cfTune;
  cf.rendering.toneMapping = 3;
  cf.grading.enabled = false;     // 颜色交回 CSS，只保留 bloom/锐化/暗角
});
await snap('E-bloomonly', true);

await f.evaluate(() => {
  const cf = window.__cfTune;
  cf.rendering.toneMapping = 3;
  cf.rendering.sharpness = 0.3;
  cf.bloom.intensity = 0.2;
  cf.bloom.blurLevel = 2;
  cf.grading.enabled = false;
  cf.vignette.intensity = 0.15;
  cf.vignette.inner = 0.3;
  cf.vignette.outer = 0.75;
});
await snap('D-restored', false);
console.log('LOGS', JSON.stringify(logs.slice(0, 6)));
await b.close();
