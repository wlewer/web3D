// 同模型同机位：我方(关调色层) vs 官方 viewer；再叠加 L4 调色层对照
import { chromium } from 'playwright';

const RAW = '/static-models/ztx/11/19-25/22/%E5%8C%97%E4%BA%AC%E5%8D%81%E4%B8%89%E9%99%B5%E6%B0%B4%E5%BA%93%E7%BA%AA%E5%BF%B5%E7%A2%91.sog';
const OUR = 'http://localhost:5173/app/supersplat-viewer26/index.html?content=' + RAW + '&wblook=0&wbpostfx=0';
const OFF = 'http://localhost:5173/app/supersplat-viewer-official/index.html?content=' + RAW;
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });

const ctx = await b.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });
const p1 = await ctx.newPage();
await p1.goto(OUR, { waitUntil: 'domcontentloaded' });

async function camState(page) {
  return page.evaluate(() => {
    try {
      const app = getApplication();
      const c = app.root.findComponents('camera')[0];
      const pos = c.entity.getPosition();
      const q = c.entity.getRotation();
      return { pos: [pos.x, pos.y, pos.z], rot: [q.x, q.y, q.z, q.w], fov: c.camera.fov, hfov: c.camera.horizontalFov };
    } catch (e) { return null; }
  }).catch(() => null);
}

let cs = null;
for (let i = 0; i < 400; i++) {
  await p1.waitForTimeout(300);
  cs = await camState(p1);
  const loaded = await p1.evaluate(() => {
    try {
      const app = getApplication();
      return !!(app && app.root && app.root.findComponents('camera').length);
    } catch (e) { return false; }
  }).catch(() => false);
  if (cs && loaded) break;
}
for (let i = 0; i < 300; i++) {
  await p1.waitForTimeout(300);
  const s = await p1.evaluate(() => {
    const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
    return sk ? { count: sk.count, frame: sk.contentFrame } : null;
  }).catch(() => null);
  if (s && s.count > 0 && s.frame) break;
}
await p1.waitForTimeout(4000);
cs = await camState(p1);
console.log('OUR_CAM', JSON.stringify(cs));
await p1.screenshot({ path: 'scripts/_tone-samecam-ours-off.png' });

// 叠加 L4 调色层（m33 + m34）
await p1.evaluate(() => document.body.classList.add('wb-l4'));
await p1.waitForTimeout(1200);
const look = await p1.evaluate(() => (window.__wbStageLook && window.__wbStageLook.state) ? window.__wbStageLook.state() : null).catch(() => null);
const fx = await p1.evaluate(() => (window.__wbPostFx && window.__wbPostFx.state) ? window.__wbPostFx.state() : null).catch(() => null);
console.log('L4_LOOK', JSON.stringify(look), 'L4_FX', JSON.stringify(fx && { active: fx.active, vig: fx.now && fx.now.vig, sharp: fx.now && fx.now.sharpness }));
await p1.screenshot({ path: 'scripts/_tone-samecam-ours-l4.png' });

// 官方 viewer 套用同一机位
const p2 = await ctx.newPage();
await p2.goto(OFF, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 200; i++) {
  await p2.waitForTimeout(300);
  const ok = await p2.evaluate(() => {
    try { return getApplication().root.findComponents('camera').length > 0; } catch (e) { return false; }
  }).catch(() => false);
  if (ok) break;
}
await p2.waitForTimeout(12000);
const setOk = await p2.evaluate((c) => {
  try {
    const cam = getApplication().root.findComponents('camera')[0];
    cam.entity.setPosition(c.pos[0], c.pos[1], c.pos[2]);
    cam.entity.setRotation(c.rot[0], c.rot[1], c.rot[2], c.rot[3]);
    cam.camera.fov = c.fov;
    cam.camera.horizontalFov = c.hfov;
    return true;
  } catch (e) { return String(e); }
}, cs);
await p2.waitForTimeout(2500);
console.log('OFF_CAM_SET', setOk, JSON.stringify(await camState(p2)));
await p2.screenshot({ path: 'scripts/_tone-samecam-official.png' });
await b.close();
