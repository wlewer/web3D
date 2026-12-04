// 同模型 LOD vs raw：相机位置/朝向对比（判断画质差异是否夹带机位差异）
import { chromium } from 'playwright';
const SCENE = process.argv[2] || '车八岭吊桥清涧';
const RAW = '/static-models/ztx/11/19-25/22/%E8%BD%A6%E5%85%AB%E5%B2%AD%E5%90%8A%E6%A1%A5%E6%B8%85%E6%B6%A7.sog';
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1500, height: 900 } })).newPage();
const cam = () => p.frames().find((fr) => /supersplat-viewer26/.test(fr.url()))?.evaluate(() => {
  try {
    const app = getApplication();
    const c = app.root.findComponents('camera')[0];
    const pos = c.entity.getPosition();
    const d = c.entity.getWorldTransform().data;
    return { pos: [+pos.x.toFixed(2), +pos.y.toFixed(2), +pos.z.toFixed(2)], fwd: [-d[8], -d[9], -d[10]].map((v) => +v.toFixed(3)), fov: c.camera ? c.camera.fov : null, hfov: c.camera ? c.camera.horizontalFov : null };
  } catch (e) { return { err: String(e) }; }
}).catch(() => null);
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
// LOD 等到 L4 + 5s
for (let i = 0; i < 300; i++) {
  await p.waitForTimeout(300);
  const s = await f.evaluate(() => (window.__wbOctreeFx && window.__wbOctreeFx.state) ? window.__wbOctreeFx.state() : null).catch(() => null);
  if (s && s.phase === 'L4') break;
}
await p.waitForTimeout(5000);
console.log('LOD_CAM', JSON.stringify(await cam()));
const base = await f.evaluate(() => location.href);
const u = new URL(base); u.searchParams.set('content', RAW);
await f.goto(u.toString()).catch(() => { });
await p.waitForTimeout(1500);
f = p.frames().find((fr) => /supersplat-viewer26/.test(fr.url())) || f;
for (let i = 0; i < 400; i++) {
  await p.waitForTimeout(300);
  const s = await f.evaluate(() => {
    const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
    return sk && sk.count > 0 && sk.contentFrame;
  }).catch(() => false);
  if (s) break;
}
await p.waitForTimeout(2500);
console.log('RAW_CAM', JSON.stringify(await cam()));
await b.close();
