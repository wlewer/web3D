// LOD L4 预算/驻留/硬件读数（判断"糊"是预算封顶还是机位/流式）
import { chromium } from 'playwright';
const NAME = process.argv[2] || '车八岭自然保护区';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1440, height: 900 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
let card = null;
for (let i = 0; i < 80 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) {
    const t = await c.locator('.showcase-card-title-overlay').first().getAttribute('title').catch(() => null) || await c.innerText().catch(() => '');
    if ((t || '').includes(NAME)) { card = c; break; }
  }
  if (!card) {
    await p.evaluate(() => { const el = document.querySelector('.app-main') || document.querySelector('main'); if (el) { el.scrollTop = el.scrollHeight; el.dispatchEvent(new Event('scroll')); } }).catch(() => {});
    await p.mouse.wheel(0, 4000);
    await p.waitForTimeout(700);
  }
}
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(1); }
await card.click();
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_IFRAME'); await b.close(); process.exit(1); }
await p.waitForTimeout(45000);
const st = await f.evaluate(async () => {
  const app = getApplication();
  const d = app.graphicsDevice;
  const fx = (window.__wbOctreeFx && window.__wbOctreeFx.state && window.__wbOctreeFx.state()) || {};
  const tier = window.__wbGpuTier || null;
  let gpu = null;
  try { const ad = await navigator.gpu.requestAdapter(); gpu = ad && ad.info ? { vendor: ad.info.vendor, arch: ad.info.architecture } : null; } catch (e) { gpu = { err: String(e).slice(0, 60) }; }
  return {
    tier, gpu,
    dev: d.width + 'x' + d.height, dpr: window.devicePixelRatio,
    sceneBudget: app.scene && app.scene.gsplat ? app.scene.gsplat.splatBudget : null,
    fxCount: fx.count, fxLive: fx.liveSplats, fxPhase: fx.phase, fxRevealBudget: fx.revealBudget, fxCamMoving: fx.camMoving, fxError: fx.error || '',
    bound: window.__wbSceneBound ? { c: [window.__wbSceneBound.center.x, window.__wbSceneBound.center.y, window.__wbSceneBound.center.z].map((v) => +v.toFixed(1)), h: [window.__wbSceneBound.halfExtents.x, window.__wbSceneBound.halfExtents.y, window.__wbSceneBound.halfExtents.z].map((v) => +v.toFixed(1)) } : null,
    cam: window.__wbCamMgr ? (() => { const c = window.__wbCamMgr().camera; return { p: [c.position.x, c.position.y, c.position.z].map((v) => +v.toFixed(1)), d: +(+c.distance).toFixed(1) }; })() : null,
  };
});
const clip = await p.locator('.sg-modal-viewer').last().boundingBox();
await p.screenshot({ clip, path: `scripts/_budget-${NAME}.png` });
console.log(JSON.stringify(st, null, 1));
await b.close();
