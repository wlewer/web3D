// LOD 视锥分配/后端明细
import { chromium } from 'playwright';
const SCENE = process.argv[2] || '车八岭吊桥清涧';
const EXTRA = process.env.EXTRA || '';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 900 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 16 && !card; i++) {
  const hit = p.locator('.showcase-card').filter({ hasText: SCENE }).first();
  if (await hit.count().catch(() => 0)) card = hit;
  else { await p.mouse.wheel(0, 3000); await p.waitForTimeout(800); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 400 && !f; i++) { await p.waitForTimeout(200); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
if (EXTRA) {
  const base = await f.evaluate(() => location.href);
  await f.goto(base + (base.includes('?') ? '&' : '?') + EXTRA).catch(() => { });
  await p.waitForTimeout(1200);
  f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || f;
  console.log('EXTRA', EXTRA);
}
for (let i = 0; i < 400; i++) {
  await p.waitForTimeout(300);
  const s = await f.evaluate(() => (window.__wbOctreeFx && window.__wbOctreeFx.state) ? window.__wbOctreeFx.state() : null).catch(() => null);
  if (s && s.phase === 'L4' && !s.streamBusy) break;
}
await p.waitForTimeout(2500);
const out = await f.evaluate(() => {
  const ox = window.__wbOctreeFx;
  let app = null; try { app = (typeof getApplication === 'function') ? getApplication() : null; } catch (e) { }
  const g = app && app.scene && app.scene.gsplat;
  const inst = window.__wbOctreeInst || null;
  let levels = null;
  try {
    if (inst && Array.isArray(inst.nodeInfos)) {
      levels = {};
      for (const n of inst.nodeInfos) { const l = n.currentLod; levels[l] = (levels[l] || 0) + 1; }
    }
  } catch (e) { }
  return {
    state: ox && ox.state ? ox.state() : null,
    fq: window.__wbFq || null,
    tier: window.__wbGpuTier || null,
    device: app && app.graphicsDevice ? app.graphicsDevice.deviceType : null,
    budget: g ? g.splatBudget : null,
    levels,
  };
}).catch((e) => ({ err: String(e) }));
if (out.state && out.state._origChunks) delete out.state._origChunks;
console.log('OUT', JSON.stringify(out));
await p.screenshot({ path: 'scripts/_lod-fq' + (EXTRA ? '-' + EXTRA.replace(/[^a-z0-9]/gi, '_') : '') + '.png' });

// 拖动 >600ms ⇒ 预算回落到出厂；停稳 700ms 后再抬
const budgetNow = () => f.evaluate(() => {
  let app = null; try { app = (typeof getApplication === 'function') ? getApplication() : null; } catch (e) { }
  const g = app && app.scene && app.scene.gsplat;
  return { budget: g ? g.splatBudget : null };
}).catch(() => null);
await p.mouse.move(750, 450);
await p.mouse.down();
for (let i = 0; i < 14; i++) { await p.mouse.move(750 + (i % 2 ? 40 : 0), 450 + (i % 3) * 2); await p.waitForTimeout(90); }
await p.mouse.up();
const during = await budgetNow();
await p.waitForTimeout(2600);
const after = await budgetNow();
console.log('MOVE_BUDGET', JSON.stringify({ during, after }));
await b.close();
