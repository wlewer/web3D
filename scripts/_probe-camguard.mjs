// 机位守护验收：读 __wbCamGuard.state() + 相机位置 + 整窗截图
import { chromium } from 'playwright';
const SCENE = process.env.SCENE || '园博园拉丁美洲花园';
const TAG = process.env.TAG || 'cam';
const WAIT = Number(process.env.WAIT || 14);
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1300, height: 850 } })).newPage();
const errs = [];
p.on('pageerror', (e) => errs.push(String(e).slice(0, 160)));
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
const pos0 = await f.evaluate(() => { try { const c = getApplication().root.findComponents('camera')[0]; const q = c.entity.getPosition(); return [q.x, q.y, q.z].map((v) => +v.toFixed(1)); } catch (e) { return null; } }).catch(() => null);
await p.waitForTimeout(WAIT * 1000);
const out = await f.evaluate(() => {
  const g = window.__wbCamGuard ? window.__wbCamGuard.state || (() => ({ reason: window.__wbCamGuard.reason, ncc: window.__wbCamGuard.ncc, decision: window.__wbCamGuard.decision, fit: window.__wbCamGuard.fit, err: window.__wbCamGuard.err }))() : null;
  let pos = null;
  try { const c = getApplication().root.findComponents('camera')[0]; const q = c.entity.getPosition(); pos = [q.x, q.y, q.z].map((v) => +v.toFixed(1)); } catch (e) { }
  return { guard: g, pos: pos };
}).catch((e) => ({ err: String(e).slice(0, 120) }));
const box = await p.locator('iframe').last().boundingBox();
await p.screenshot({ path: `scripts/_camguard-${TAG}.png`, clip: { x: box.x + 2, y: box.y + 2, width: box.width - 4, height: box.height - 4 } });
console.log('SCENE', SCENE, 'pos0', JSON.stringify(pos0), 'after', JSON.stringify(out), 'ERRS', JSON.stringify(errs.slice(0, 2)));
await b.close();
