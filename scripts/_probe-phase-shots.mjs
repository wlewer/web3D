// 每相位整窗截图（含 m33 CSS 调色），用于肉眼验收 L1-L4 观感
import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '雅鹿展台';
const MODE = process.env.MODE || 'sog';
const TAG = process.env.TAG || MODE;
const WAIT = Number(process.env.WAIT || 14);
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
await p.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
let card = null;
for (const c of await p.locator('.showcase-card').all()) if ((await c.innerText()).includes(SCENE)) { card = c; break; }
if (!card) { console.log('NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 200 && !f; i++) { await p.waitForTimeout(250); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('NO_VIEWER_FRAME'); await b.close(); process.exit(2); }
const box = await p.locator('iframe').last().boundingBox();
const clip = { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 };
await p.waitForTimeout(WAIT * 1000);
const st = () => f.evaluate((m) => {
  const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
  const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
  const s = (oc && oc.phase) ? oc : (sk || oc);
  return s ? { ph: s.phase, cm: typeof s.colorMix === 'number' ? +s.colorMix.toFixed(2) : null, cls: document.body.className, grade: window.__wbStageLook && window.__wbStageLook.state ? window.__wbStageLook.state().grade : null } : null;
}, MODE).catch(() => null);
const fired = await f.evaluate((m) => { try { if (m === 'lod') { window.__wbOctreeFx.auto(); return 'auto'; } return window.__wbSkeleton.replay() ? 'replay' : 'false'; } catch (e) { return String(e); } }, MODE);
console.log('REPLAY', fired);
const seen = {};
for (let i = 0; i < 120; i++) {
  await p.waitForTimeout(400);
  const s = await st();
  if (!s || !s.ph) continue;
  if (!seen[s.ph]) {
    seen[s.ph] = 1;
    await p.waitForTimeout(500);   // 等 CSS 过渡落定
    await p.screenshot({ path: `scripts/_look-${TAG}-${s.ph}.png`, clip });
    console.log('SHOT', s.ph, JSON.stringify(s));
  }
  if (seen.L4) break;
}
console.log('SEEN', JSON.stringify(Object.keys(seen)));
await b.close();
