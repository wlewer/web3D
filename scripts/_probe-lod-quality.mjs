// LOD 画质取证：预算/驻留/层级分布/渲染后端 + 截图
import { chromium } from 'playwright';

const SCENE = process.argv[2] || '车八岭吊桥清涧';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 900 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));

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

// 等 LOD 激活、L4、停稳
let snap = null;
for (let i = 0; i < 400; i++) {
  await p.waitForTimeout(300);
  snap = await f.evaluate(() => {
    const ox = window.__wbOctreeFx;
    const st = ox && ox.state ? ox.state() : null;
    const inst = window.__wbOctreeInst || null;
    let app = null; try { app = (typeof getApplication === 'function') ? getApplication() : null; } catch (e) { }
    const g = app && app.scene && app.scene.gsplat;
    const own = inst ? Object.keys(inst) : [];
    return {
      state: st,
      verify: ox && ox.verify ? ox.verify() : null,
      tier: window.__wbGpuTier || null,
      device: app && app.graphicsDevice ? app.graphicsDevice.deviceType : null,
      budget: g ? g.splatBudget : null,
      gsplatKeys: g ? Object.keys(g).filter((k) => /splat|count|budget|lod|level/i.test(k)) : [],
      gsplatVals: g ? Object.fromEntries(Object.entries(g).filter(([k]) => /splatBudget|splatCount|splatRender|splatLoaded|numSplats/i.test(k)).map(([k, v]) => [k, typeof v === 'number' ? v : String(v).slice(0, 40)])) : null,
      instKeys: own,
      instVals: inst ? Object.fromEntries(own.map((k) => {
        const v = inst[k];
        if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') return [k, v];
        if (Array.isArray(v)) return [k, 'array:' + v.length];
        if (v && typeof v === 'object') return [k, 'obj:' + Object.keys(v).slice(0, 8).join(',')];
        return [k, typeof v];
      })) : null,
    };
  }).catch(() => null);
  const st = snap && snap.state;
  if (st && st.phase === 'L4' && !st.playing && (st.liveSplats | 0) > 0) break;
}
console.log('SNAP', JSON.stringify(snap, null, 1).slice(0, 4000));

// 移动一下再停稳，触发预算台阶
await p.mouse.move(750, 450); await p.mouse.down(); await p.mouse.move(760, 450); await p.mouse.up();
await p.waitForTimeout(2500);
const after = await f.evaluate(() => {
  let app = null; try { app = (typeof getApplication === 'function') ? getApplication() : null; } catch (e) { }
  const g = app && app.scene && app.scene.gsplat;
  const ox = window.__wbOctreeFx;
  return {
    state: ox && ox.state ? ox.state() : null,
    budget: g ? g.splatBudget : null,
    vals: g ? Object.fromEntries(Object.entries(g).filter(([k]) => /splatBudget|splatCount|splatRender|splatLoaded|numSplats/i.test(k)).map(([k, v]) => [k, typeof v === 'number' ? v : String(v).slice(0, 40)])) : null,
  };
}).catch((e) => ({ err: String(e) }));
console.log('AFTER_IDLE', JSON.stringify(after));

await p.screenshot({ path: 'scripts/_lod-quality-lod.png' });
console.log('pageerrors=', errs.slice(0, 3));
await b.close();
