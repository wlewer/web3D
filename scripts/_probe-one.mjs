// 单模型直连取证：?content=<url> 打开 viewer26，读 sceneBound/相位/机位，再回灌保存机位复现。
// 用法：node scripts/_probe-one.mjs <contentUrl相对路径> [cameraParamsJson]
import { chromium } from 'playwright';

const rel = process.argv[2] || '/static-models/converted/2026年丽水世界摄影/lod-meta.json';
const camRaw = process.argv[3] || '';
const base = 'http://127.0.0.1:8000';
const url = `${base}/app/supersplat-viewer26/index.html?content=${encodeURIComponent(rel)}&webgpu&noui=1&ministats=1`;

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1280, height: 800 } })).newPage();
const reqs = [];
const errs = [];
p.on('request', (r) => { const u = r.url(); if (/static-models|meta\.json/.test(u)) reqs.push(decodeURIComponent(u).slice(-90)); });
p.on('requestfailed', (r) => errs.push(r.url().slice(-80) + ' :: ' + (r.failure()?.errorText || '')));
p.on('console', (m) => { const t = m.text(); if (/error|fail|wb:fit|sceneBound|octree/i.test(t)) errs.push('LOG ' + t.slice(0, 160)); });
p.on('pageerror', (e) => errs.push('PAGEERR ' + String(e).slice(0, 160)));

await p.goto(url, { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(26000);
const snap = () => p.evaluate(() => {
  const o = { ph: (window.__wbPhase || {}).phase || 'off', bound: null, cam: null, oct: null, stale: window.__wbCamStale || null };
  try {
    const sb = window.__wbSceneBound;
    if (sb && sb.center && sb.halfExtents) o.bound = {
      c: [sb.center.x, sb.center.y, sb.center.z].map((v) => +v.toFixed(2)),
      h: [sb.halfExtents.x, sb.halfExtents.y, sb.halfExtents.z].map((v) => +v.toFixed(2)),
    };
  } catch (e) { o.bErr = String(e).slice(0, 60); }
  try {
    const cm = window.__wbCamMgr && window.__wbCamMgr();
    const c = cm && cm.camera;
    if (c && c.position) o.cam = { p: [c.position.x, c.position.y, c.position.z].map((v) => +v.toFixed(2)), d: +(+c.distance).toFixed(3) };
  } catch (e) { o.cErr = String(e).slice(0, 60); }
  try { o.oct = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null; } catch (e) { o.oErr = String(e).slice(0, 60); }
  return o;
});
const before = await snap();
await p.screenshot({ path: `scripts/_one-autofit.png` });
let after = null;
if (camRaw) {
  const cam = JSON.parse(camRaw);
  await p.evaluate((c) => { window.postMessage({ type: 'restore-camera', content: { camera: c } }, '*'); }, cam);
  await p.waitForTimeout(14000);
  after = await snap();
  await p.screenshot({ path: `scripts/_one-savedcam.png` });
}
console.log(JSON.stringify({ before, after, reqs: reqs.slice(0, 10), errs: errs.slice(-8) }, null, 1));
await b.close();
