// showcase ?rawpref=1 真入口验证：卡片点击后 content 是否走 raw .sog
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 900 } })).newPage();
await p.goto('http://localhost:5173/showcase?rawpref=1', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(4500);
await p.mouse.move(700, 500);
let card = null;
for (let i = 0; i < 16 && !card; i++) {
  const hit = p.locator('.showcase-card').filter({ hasText: '车八岭吊桥清涧' }).first();
  if (await hit.count().catch(() => 0)) card = hit;
  else { await p.mouse.wheel(0, 3000); await p.waitForTimeout(800); }
}
if (!card) { console.log('FAIL NO_CARD'); await b.close(); process.exit(2); }
await card.click();
await p.waitForSelector('iframe', { timeout: 90000 });
let f = null;
for (let i = 0; i < 500 && !f; i++) { await p.waitForTimeout(200); f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || null; }
if (!f) { console.log('FAIL NO_FRAME'); await b.close(); process.exit(2); }
const href = await f.evaluate(() => location.href);
const content = new URL(href).searchParams.get('content') || '';
console.log('CONTENT', decodeURIComponent(content).slice(0, 160));
let st = null;
for (let i = 0; i < 500; i++) {
  await p.waitForTimeout(300);
  st = await f.evaluate(() => {
    const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
    const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    return { count: sk && sk.count, phase: sk && sk.phase, frame: sk && sk.contentFrame, ocActive: oc && oc.active };
  }).catch(() => null);
  if (st && st.count > 0 && st.frame) break;
}
console.log('STATE', JSON.stringify(st));
await p.waitForTimeout(2500);
await p.screenshot({ path: 'scripts/_rawpref.png' });
await b.close();
