import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '卓别林雕像';
const TAG = process.env.TAG || 'cm';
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

const bind = () => f.evaluate(() => {
  const app = getApplication();
  const comp = (app.root.findComponents('camera') || [])[0];
  const pass = comp && comp.framePasses && comp.framePasses[0];
  window.__cfm = (pass && pass.cameraFrame) || null;
  return !!window.__cfm;
});
if (!(await bind())) { console.log('NO_CAMERA_FRAME'); process.exit(1); }

const renderN = (n) => f.evaluate((N) => new Promise((res) => {
  const app = getApplication();
  let k = 0;
  const tick = () => { app.renderNextFrame = true; if (++k < N) requestAnimationFrame(tick); else setTimeout(res, 120); };
  requestAnimationFrame(tick);
}), n);

const setVariant = (v) => f.evaluate((V) => {
  const cf = window.__cfm;
  cf.rendering.toneMapping = V.tone;
  cf.rendering.sharpness = V.sharp;
  if (V.bloom !== undefined) { cf.bloom.intensity = V.bloom; cf.bloom.blurLevel = V.blur; }
  if (V.css !== undefined) {
    const cv = document.querySelector('canvas');
    if (cv) cv.style.filter = V.css || 'none';
  }
  cf.colorEnhance.enabled = !!V.enh;
  if (V.enh) {
    cf.colorEnhance.shadows = V.enh.shadows;
    cf.colorEnhance.highlights = V.enh.highlights;
    cf.colorEnhance.vibrance = V.enh.vibrance;
    cf.colorEnhance.midtones = V.enh.midtones;
    cf.colorEnhance.dehaze = V.enh.dehaze;
  }
  cf.update();
  return true;
}, v);

const perf = async (label) => {
  const r = await f.evaluate(() => new Promise((res) => {
    const app = getApplication();
    let n = 0, frames = 0;
    const t0 = performance.now();
    const onEnd = () => { frames++; };
    app.on('frameend', onEnd);
    const drive = () => { app.renderNextFrame = true; if (++n < 60) requestAnimationFrame(drive); else setTimeout(() => { app.off('frameend', onEnd); const ms = performance.now() - t0; res({ frames, perFrame: frames ? +(ms / frames).toFixed(2) : null }); }, 150); };
    requestAnimationFrame(drive);
  }));
  console.log('PERF', label, JSON.stringify(r));
};

const variants = [
  { name: 'A-aces', tone: 3, sharp: 0.5 },
  { name: 'B-none', tone: 6, sharp: 0.5 },
  { name: 'C-linear', tone: 0, sharp: 0.5 },
  { name: 'D-filmic', tone: 1, sharp: 0.5 },
  { name: 'E-aces2', tone: 4, sharp: 0.5 },
  { name: 'F-dehaze35', tone: 3, sharp: 0.5, enh: { shadows: 0, highlights: 0, vibrance: 0.35, midtones: 0, dehaze: 0.35 } },
  { name: 'G-dehaze60', tone: 3, sharp: 0.5, enh: { shadows: 0, highlights: 0, vibrance: 0.3, midtones: 0, dehaze: 0.6 } },
  { name: 'H-sharp08', tone: 3, sharp: 0.8 },
  { name: 'I-dehaze45', tone: 3, sharp: 0.5, enh: { shadows: 0, highlights: 0, vibrance: 0.3, midtones: 0, dehaze: 0.45 } },
  { name: 'J-dehaze35-lh', tone: 3, sharp: 0.5, enh: { shadows: 0, highlights: -0.1, vibrance: 0.35, midtones: 0, dehaze: 0.35 } },
  { name: 'K-dehaze45-lh', tone: 3, sharp: 0.5, enh: { shadows: 0, highlights: -0.1, vibrance: 0.3, midtones: 0, dehaze: 0.45 } },
  { name: 'L-J-sharp08', tone: 3, sharp: 0.8, enh: { shadows: 0, highlights: -0.1, vibrance: 0.35, midtones: 0, dehaze: 0.35 } },
  { name: 'M-J-sharp10', tone: 3, sharp: 1.0, enh: { shadows: 0, highlights: -0.1, vibrance: 0.35, midtones: 0, dehaze: 0.35 } },
  { name: 'P-bloom8', tone: 3, sharp: 1.0, bloom: 0.3, blur: 8, enh: { shadows: 0, highlights: -0.1, vibrance: 0.35, midtones: 0, dehaze: 0.35 } },
  { name: 'Q-bloom16', tone: 3, sharp: 1.0, bloom: 0.25, blur: 16, enh: { shadows: 0, highlights: -0.1, vibrance: 0.35, midtones: 0, dehaze: 0.35 } },
  { name: 'R-css-none', tone: 3, sharp: 1.0, css: '', enh: { shadows: 0, highlights: -0.1, vibrance: 0.35, midtones: 0, dehaze: 0.35 } },
  { name: 'S-css-c110-s105', tone: 3, sharp: 1.0, css: 'contrast(1.10) saturate(1.05)', enh: { shadows: 0, highlights: -0.1, vibrance: 0.35, midtones: 0, dehaze: 0.35 } },
  { name: 'T-css-c118-s100', tone: 3, sharp: 1.0, css: 'contrast(1.18) saturate(1.00)', enh: { shadows: 0, highlights: -0.1, vibrance: 0.35, midtones: 0, dehaze: 0.35 } },
  { name: 'U-css-current', tone: 3, sharp: 1.0, css: 'contrast(1.18) brightness(0.97) saturate(1.10)', enh: { shadows: 0, highlights: -0.1, vibrance: 0.35, midtones: 0, dehaze: 0.35 } }
];
for (const v of variants) {
  await setVariant(v);
  await renderN(8);
  await p.waitForTimeout(200);
  await p.screenshot({ path: `scripts/_${TAG}-${v.name}.png`, clip });
  if (v.name === 'A-aces' || v.name === 'F-dehaze35' || v.name === 'H-sharp08') await perf(v.name);
  console.log('VAR', v.name);
}
await f.evaluate(() => { const cf = window.__cfm; cf.rendering.toneMapping = 3; cf.rendering.sharpness = 1.0; cf.colorEnhance.enabled = true; cf.update(); const cv = document.querySelector('canvas'); if (cv) cv.style.filter = 'contrast(1.18) brightness(0.97) saturate(1.10)'; });
await renderN(6);
console.log('LOGS', JSON.stringify(logs.slice(0, 6)));
await b.close();
