import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '卓别林雕像';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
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
await p.waitForTimeout(2000);
const info = await f.evaluate(() => {
  const app = getApplication();
  const out = { comps: [], renderer: {} };
  const comps = app.root.findComponents('gsplat') || [];
  for (let i = 0; i < comps.length; i++) {
    const c = comps[i] || {};
    const r = c.resource || {};
    const inst = c.instance || {};
    out.comps.push({
      name: c.entity && c.entity.name,
      compKeys: Object.keys(c).slice(0, 40),
      instKeys: Object.keys(inst).slice(0, 40),
      inst: {
        lodLevel: inst.lodLevel, splatCount: inst.splatCount, numSplats: inst.numSplats,
        lastCameraPosition: inst.lastCameraPosition && [inst.lastCameraPosition.x, inst.lastCameraPosition.y, inst.lastCameraPosition.z],
        renderer: inst.renderer && inst.renderer.constructor && inst.renderer.constructor.name
      },
      res: { numSplats: r.numSplats, maxLodLevel: r.maxLodLevel, splatCount: r.splatCount, levels: r.levels && r.levels.length },
      lodCfg: { base: c._lodBaseDistance, mult: c._lodMultiplier, min: c._lodRangeMin, max: c._lodRangeMax, unified: !!c._unified },
      params: c._parameters,
      asset: c.asset ? { numSplats: c.asset.numSplats, lodLevels: c.asset.lodLevels && c.asset.lodLevels.length, name: c.asset.name } : null
    });
  }
  const rr = app.renderer;
  out.renderer.keys = rr ? Object.keys(rr).slice(0, 60) : null;
  out.renderer.lod = rr ? { lodLevel: rr.lodLevel, lodUpdateDistance: rr.lodUpdateDistance, splatBudget: rr.splatBudget, gpuSorted: rr.gpuSorted } : null;
  out.quality = window.__wbGpuTier || null;
  const dir = rr && rr.gsplatDirector;
  out.director = dir ? { keys: Object.keys(dir).slice(0, 40), gsplatCount: rr._gsplatCount } : { gsplatCount: rr && rr._gsplatCount };
  return out;
});
console.log('LODINFO', JSON.stringify(info).slice(0, 2400));
await b.close();
