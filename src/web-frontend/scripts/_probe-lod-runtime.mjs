// 取证：LOD 模型在引擎里实际渲染到第几档、有多少 splat、LOD 预算/渲染缩放是多少。
// 用法：node scripts/_probe-lod-runtime.mjs ["卡片关键字"]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = process.argv[2] || '2026年丽水世界摄影';
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await page.locator('.showcase-card', { hasText: KEY }).first().click();
await page.waitForSelector('iframe', { timeout: 60000 });
await sleep(20000);
const DUMP = `(() => {
  const g = window.__wbGlobal ? window.__wbGlobal() : null;
  if (!g) return { err: 'no __wbGlobal' };
  const out = {};
  const app = g.app;
  const root = app && app.scene && app.scene.root;
  const comps = [];
  const visit = (n) => {
    if (!n) return;
    let gs = [];
    try { gs = n.findComponents ? n.findComponents('gsplat') : []; } catch (e) {}
    for (const c of gs) {
      const a = c.splatAsset || null;
      comps.push({
        node: n.name,
        comp: { lodSplatCount: c.lodSplatCount, lodRenderScale: c.lodRenderScale, lodBaseSize: c.lodBaseSize,
          lodTerminateThreshold: c.lodTerminateThreshold, pixelScale: c.pixelScale,
          activeSplats: c.activeSplats, numSplats: c.numSplats, lodProgress: c.lodProgress,
          visibleRegion: c.visibleRegion ? String(c.visibleRegion) : null },
        state: c.state ? { numChunks: c.state.numChunks, visibleSplats: c.state.visibleSplats,
          renderScale: c.state.renderScale, lodSplatCount: c.state.lodSplatCount,
          lodActive: c.state.lodActive, gpuTiles: c.state._gpuTilesActive } : null,
        asset: a ? { numSplats: a.numSplats, lod: a.lod ? { levels: a.lod.levels, counts: a.lod.counts } : null } : null
      });
    }
    (n.children || []).forEach(visit);
  };
  if (root) visit(root);
  out.gsplats = comps;
  out.settingsKeys = g.settings ? Object.getOwnPropertyNames(g.settings).filter(k => /lod|splat|scale|quality|sh$/i.test(k)).join(',') : '';
  out.stateKeys = g.state ? Object.keys(g.state).join(',') : '';
  const cam = g.camera;
  out.cam = cam ? { pos: cam.position ? cam.position.toArray().map(v=>+v.toFixed(2)) : null } : null;
  if (window.__wbReveal && window.__wbReveal.state) out.reveal = window.__wbReveal.state();
  return out;
})()`;
for (let i = 0; i < 4; i += 1) {
  const el = await page.$('iframe');
  const f = el && await el.contentFrame();
  if (!f) { console.log('no frame'); break; }
  const d = await f.evaluate(DUMP).catch((e) => ({ err: String(e).slice(0, 300) }));
  console.log(`--- 采样 ${i} ---`);
  console.log(JSON.stringify(d, null, 1).slice(0, 4000));
  await sleep(15000);
}
await browser.close();
