// LOD 8M 收敛：90s 内 live/层级/加载器队列/网络完成数，并分段截图
import { chromium } from 'playwright';
const SCENE = process.argv[2] || '车八岭吊桥清涧';
const CONC = Number(process.env.CONC || 0);
const EXTRA = process.env.EXTRA || '';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 900 } })).newPage();
let reqDone = 0, reqChunk = 0;
p.on('requestfinished', (r) => {
  reqDone++;
  if (/\.webp|meta\.json/i.test(r.url())) reqChunk++;
});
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
  const st = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
  const inst = window.__wbOctreeInst || null;
  let levels = null, fr = null, ld = null;
  try {
    if (inst && Array.isArray(inst.nodeInfos)) {
      levels = {};
      for (const n of inst.nodeInfos) { const l = n.currentLod; levels[l] = (levels[l] || 0) + 1; }
    }
    fr = inst && inst.octree && inst.octree.fileResources ? inst.octree.fileResources.size : null;
  } catch (e) { }
  try {
    ld = (window.__wbOctreeFx && window.__wbOctreeFx.loader) ? (() => {
      const l = window.__wbOctreeFx.loader();
      return l ? { max: l.maxConcurrentLoads, loading: l._currentlyLoading ? l._currentlyLoading.size : null, queue: l._loadQueue ? l._loadQueue.length : null } : null;
    })() : null;
  } catch (e) { }
  let app = null; try { app = (typeof getApplication === 'function') ? getApplication() : null; } catch (e) { }
  return {
    live: st && st.liveSplats, phase: st && st.phase, budget: app && app.scene && app.scene.gsplat ? app.scene.gsplat.splatBudget : null,
    levels, fr, loader: ld, reqDone: 0,
  };
}).catch(() => null);
for (let i = 0; i < 300; i++) { await p.waitForTimeout(300); const s = await read(); if (s && s.phase === 'L4') break; }
if (EXTRA) {
  const base = await f.evaluate(() => location.href);
  await f.goto(base + (base.includes('?') ? '&' : '?') + EXTRA).catch(() => { });
  await p.waitForTimeout(1200);
  f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || f;
  console.log('EXTRA', EXTRA);
}
if (CONC > 0) {
  await f.evaluate((c) => { const l = window.__wbOctreeFx && window.__wbOctreeFx.loader ? window.__wbOctreeFx.loader() : null; if (l) l.maxConcurrentLoads = c; }, CONC).catch(() => { });
  console.log('CONC_SET', CONC);
}
for (let i = 0; i < 19; i++) {
  const s = await read();
  if (s) s.reqDone = reqDone; if (s) s.reqChunk = reqChunk;
  console.log('T+' + (i * 5) + 's', JSON.stringify(s));
  if (i === 2) await p.screenshot({ path: 'scripts/_lod-conv-10s.png' });
  if (i === 6) await p.screenshot({ path: 'scripts/_lod-conv-30s.png' });
  await p.waitForTimeout(5000);
}
await p.screenshot({ path: 'scripts/_lod-conv-90s.png' });
try {
  await f.evaluate(() => { try { window.__wbOctreeFx.setProgress(1); } catch (e) { } });
  await p.waitForTimeout(2000);
  await p.screenshot({ path: 'scripts/_lod-conv-refresh.png' });
  // 微移相机（不重播图案）：触发 LOD 重选/重排，再截图
  await p.mouse.move(760, 460);
  await p.mouse.down();
  await p.mouse.move(766, 460);
  await p.mouse.up();
  await p.waitForTimeout(1600);
  await p.screenshot({ path: 'scripts/_lod-conv-nudge.png' });
  const stR = await read();
  console.log('NUDGE', JSON.stringify({ live: stR && stR.live, levels: stR && stR.levels }));
  await p.waitForTimeout(2500);
  await p.screenshot({ path: 'scripts/_lod-conv-random.png' });
  const st2 = await read();
  console.log('PATTERN_RANDOM', JSON.stringify({ mode: st2 && st2.state && st2.state.modeKey, live: st2 && st2.live }));
} catch (e) { console.log('PATTERN_ERR', String(e)); }
await b.close();
