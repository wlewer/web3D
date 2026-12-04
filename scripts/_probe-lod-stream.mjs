// LOD 流式收敛取证：L4 后 60s 内 live/预算/节点层级分布/文件加载数
import { chromium } from 'playwright';

const SCENE = process.argv[2] || '车八岭吊桥清涧';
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

const read = () => f.evaluate(() => {
  const ox = window.__wbOctreeFx;
  const st = ox && ox.state ? ox.state() : null;
  const inst = window.__wbOctreeInst || null;
  let app = null; try { app = (typeof getApplication === 'function') ? getApplication() : null; } catch (e) { }
  const g = app && app.scene && app.scene.gsplat;
  let levels = null, nodes = null, files = null, octLevels = null;
  try {
    if (inst && Array.isArray(inst.nodeInfos)) {
      nodes = inst.nodeInfos.length;
      levels = {};
      for (const n of inst.nodeInfos) { const l = n.currentLod; levels[l] = (levels[l] || 0) + 1; }
    }
    if (inst && inst.octree) {
      octLevels = inst.octree.lodLevels;
      files = inst.octree.fileResources ? inst.octree.fileResources.size : null;
    }
  } catch (e) { /* ignore */ }
  return {
    live: st && st.liveSplats, count: st && st.count, phase: st && st.phase,
    budget: g ? g.splatBudget : null, engineBudget: st && st.engineBudget,
    revealBudget: st && st.revealBudget, pending: st && st.pendingNow,
    busy: st && st.streamBusy, done: st && st._doneN, fxLoaded: st && st._fxLoaded,
    nodes, files, octLevels, levels,
  };
}).catch(() => null);

for (let i = 0; i < 300; i++) { await p.waitForTimeout(300); const s = await read(); if (s && s.phase === 'L4' && !s.busy) break; }
let last = '';
for (let i = 0; i < 13; i++) {
  const s = await read();
  const line = JSON.stringify(s);
  if (line !== last) { console.log('T+' + (i * 5) + 's', line); last = line; }
  await p.waitForTimeout(5000);
}
await p.screenshot({ path: 'scripts/_lod-stream-60s.png' });
await b.close();
