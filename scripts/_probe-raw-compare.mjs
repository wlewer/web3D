// 原始 SOG(quad) 同机位对照：LOD 8M vs raw
import { chromium } from 'playwright';
const SCENE = process.argv[2] || '车八岭吊桥清涧';
const RAW = '/static-models/ztx/11/19-25/22/%E8%BD%A6%E5%85%AB%E5%B2%AD%E5%90%8A%E6%A1%A5%E6%B8%85%E6%B6%A7.sog';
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
const base = await f.evaluate(() => location.href);
const u = new URL(base);
u.searchParams.set('content', RAW);
console.log('RAW_URL', u.toString().slice(0, 220));
await f.goto(u.toString()).catch(() => { });
await p.waitForTimeout(1500);
f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || f;

let st = null;
for (let i = 0; i < 500; i++) {
  await p.waitForTimeout(300);
  st = await f.evaluate(() => {
    const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
    const oc = window.__wbOctreeFx && window.__wbOctreeFx.state ? window.__wbOctreeFx.state() : null;
    return { sk, oc };
  }).catch(() => null);
  if (st && st.sk && st.sk.count > 0 && st.sk.contentFrame) break;
}
console.log('RAW_STATE', JSON.stringify({ count: st && st.sk && st.sk.count, phase: st && st.sk && st.sk.phase, frame: st && st.sk && st.sk.contentFrame, ocActive: st && st.oc && st.oc.active }));
await p.waitForTimeout(2500);
await p.screenshot({ path: 'scripts/_raw-compare.png' });
await b.close();
