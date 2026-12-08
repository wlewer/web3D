import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500); await p.mouse.move(650, 450);
let card = null;
for (let i = 0; i < 14 && !card; i++) {
  for (const c of await p.locator('.showcase-card').all()) { if ((await c.innerText()).includes(process.env.SCENE || '某厂车间')) { card = c; break; } }
  if (!card) { await p.mouse.wheel(0, 4000); await p.waitForTimeout(1200); }
}
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
const f = p.frames().find((fr) => fr !== p.mainFrame());
await p.waitForTimeout(22000);
await f.evaluate(() => { try { const g = window.__wbGlobal(); g.events.fire('inputEvent', 'toggleWalk'); } catch (e) {} });
await p.waitForTimeout(2500);
// 点画面中下方（地面，正前方 10m 左右）
if (process.env.DIRECT === '1') {
  await f.evaluate(() => { const g = window.__wbGlobal(); const v = g.camera.getPosition().clone(); v.x = 75; v.y = -0.8; v.z = -115; g.events.fire('navigateTo', v, null, 1); });
} else {
  const canvas = f.locator('canvas').first();
  const box = await canvas.boundingBox();
  await p.mouse.click(box.x + box.width * Number(process.env.CLICK_X || 0.5), box.y + box.height * 0.72);
}
const info = await f.evaluate(() => {
  try {
    const cm = window.__wbCamMgr && window.__wbCamMgr();
    const ws = cm && cm.walkSource;
    const dbg = window.__wbPlanWalkPath && window.__wbPlanWalkPath.debug ? window.__wbPlanWalkPath.debug() : null;
    const path = ws && ws._path ? ws._path.slice(0, 18).map((v) => [+v.x.toFixed(2), +v.z.toFixed(2)]) : null;
    return { dbg, pathN: ws && ws._path ? ws._path.length : null, path };
  } catch (e) { return { err: String(e) }; }
});
console.log('PLAN=', JSON.stringify(info));
const samples = [];
for (let i = 0; i < 40; i++) {
  await p.waitForTimeout(100);
  const s = await f.evaluate(() => {
    try {
      const g = window.__wbGlobal();
      const cm = window.__wbCamMgr && window.__wbCamMgr();
      const ws = cm && cm.walkSource;
      const cam = cm && cm.camera;
      const pos = cam ? cam.position : g.camera.getPosition();
      return {
        x: +pos.x.toFixed(3), z: +pos.z.toFixed(3),
        yaw: cam ? +cam.angles.y.toFixed(2) : null,
        avoid: ws ? +ws._avoid.toFixed(3) : null,
        avoidT: ws ? +ws._avoidTarget.toFixed(1) : null,
        sign: ws ? ws._avoidSign : null,
        detour: ws ? +ws._detour.toFixed(2) : null,
        dside: ws ? ws._detourSide : null,
        yawRate: ws ? +ws._yawRate.toFixed(2) : null,
        pathIdx: ws ? ws._pathIndex : null,
        pathN: ws && ws._path ? ws._path.length : null,
        partial: ws ? ws._pathPartial : null,
      };
    } catch (e) { return { err: String(e) }; }
  });
  samples.push(s);
}
const xs = samples.map((s) => s.x).filter((v) => typeof v === 'number');
const zs = samples.map((s) => s.z).filter((v) => typeof v === 'number');
const yaws = samples.map((s) => s.yaw).filter((v) => typeof v === 'number');
const span = (a) => (a.length ? +(Math.max(...a) - Math.min(...a)).toFixed(2) : null);
const rev = samples.map((q) => q.yaw).filter((v) => typeof v === 'number').reduce((acc, v, i, a) => { if (i === 0) return acc; const d = v - a[i - 1]; if (Math.abs(d) < 0.15) return acc; if (!acc.last) { acc.last = Math.sign(d); return acc; } if (Math.sign(d) !== acc.last) { acc.n++; acc.last = Math.sign(d); } return acc; }, { n: 0, last: 0 });
console.log('yawReversals=', rev.n);
console.log('SUMMARY x-span=', span(xs), 'z-span=', span(zs), 'yaw-span=', span(yaws));
console.log('samples=', JSON.stringify(samples.filter((_, i) => i % 4 === 0)));
await b.close();
