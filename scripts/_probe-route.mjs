// 路线判定取证：同一模型同时打印 m27(LOD/octree) 与 m15(quad) 状态 + iframe URL
// 用法：SCENE=深圳北站 node scripts/_probe-route.mjs
import { chromium } from 'playwright';

const SCENE = process.env.SCENE || '深圳北站';
const WAIT_S = Number(process.env.WAIT_S || 12);
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 14 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
  if (!card) { await p.mouse.wheel(0, 3000); await p.waitForTimeout(700); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 300 && !f; i++) { await p.waitForTimeout(150); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
const read = () => f.evaluate(() => {
  const pick = (s, keys) => { const o = {}; if (!s) return null; keys.forEach((k) => { o[k] = s[k]; }); return o; };
  let oc = null, sk = null;
  try { oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null; } catch (e) { }
  try { sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null; } catch (e) { }
  return {
    search: location.search.slice(0, 400),
    body: document.body.className,
    oc: pick(oc, ['installed', 'active', 'renderers', 'count', 'phase', 'coarseReady', 'liveSplats', 'reason']),
    sk: pick(sk, ['installed', 'count', 'phase', 'skelRatio', 'durTotalMs']),
    lodRoute: window.__wbLodRoute || null
  };
}).catch(() => null);
for (let t = 0; t <= WAIT_S; t += 2) {
  await p.waitForTimeout(2000);
  console.log('T+' + (t + 2) + 's', JSON.stringify(await read()));
}
await b.close();
