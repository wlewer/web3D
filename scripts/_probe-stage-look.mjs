import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '卓别林雕像';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push('pageerror: ' + e.message));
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
f.on('console', (m) => { if (m.type() === 'error' || /wb:look/.test(m.text())) errs.push(m.type() + ': ' + m.text().slice(0, 160)); });

let st = null;
for (let i = 0; i < 400; i++) {
  await p.waitForTimeout(120);
  try {
    st = await f.evaluate(() => {
      const s = window.__wbOctreeFx && window.__wbOctreeFx.state && window.__wbOctreeFx.state();
      return s ? { phase: s.phase, look: window.__wbStageLook && window.__wbStageLook.state ? window.__wbStageLook.state() : null } : null;
    });
    if (st && st.phase === 'L4') break;
  } catch { /* frame busy */ }
}
await p.waitForTimeout(1500);
const final = await f.evaluate(() => {
  const sb = window.__wbSceneBound || (window.viewer && window.viewer.sceneBound);
  const cm = (typeof window.__wbCamMgr === 'function') ? window.__wbCamMgr() : null;
  return {
    look: window.__wbStageLook && window.__wbStageLook.state ? window.__wbStageLook.state() : null,
    postfx: window.__wbPostFx && window.__wbPostFx.state ? window.__wbPostFx.state() : null,
    filter: getComputedStyle(document.getElementById('application-canvas')).filter,
    dimOpacity: getComputedStyle(document.getElementById('wb-stage-dim') || document.body).opacity,
    bound: sb ? { c: [sb.center.x, sb.center.y, sb.center.z].map((v) => +v.toFixed(1)), h: [sb.halfExtents.x, sb.halfExtents.y, sb.halfExtents.z].map((v) => +v.toFixed(1)) } : null,
    cam: !!(cm && cm.camera)
  };
});
console.log('FINAL', JSON.stringify(final));
console.log('CONSOLE', JSON.stringify(errs.slice(0, 10)));
await b.close();
