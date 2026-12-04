// 同机位色调对照 v2：我方基础 / 我方强制L4 / 官方 viewer
import { chromium } from 'playwright';

const RAW = '/static-models/ztx/11/19-25/22/%E5%8C%97%E4%BA%AC%E5%8D%81%E4%B8%89%E9%99%B5%E6%B0%B4%E5%BA%93%E7%BA%AA%E5%BF%B5%E7%A2%91.sog';
const OUR = 'http://localhost:5173/app/supersplat-viewer26/index.html?content=' + RAW;
const OFF = 'http://localhost:5173/app/supersplat-viewer-official/index.html?content=' + RAW;
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });

async function ourCam(p) {
  return p.evaluate(() => {
    try {
      const c = getApplication().root.findComponents('camera')[0];
      const pos = c.entity.getPosition();
      const q = c.entity.getRotation();
      return { pos: [pos.x, pos.y, pos.z], rot: [q.x, q.y, q.z, q.w], fov: c.camera.fov };
    } catch (e) { return null; }
  }).catch(() => null);
}

const p1 = await ctx.newPage();
await p1.goto(OUR, { waitUntil: 'domcontentloaded' });
let st = null;
for (let i = 0; i < 400; i++) {
  await p1.waitForTimeout(300);
  st = await p1.evaluate(() => {
    const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
    return sk ? { count: sk.count, frame: sk.contentFrame } : null;
  }).catch(() => null);
  if (st && st.count > 0 && st.frame) break;
}
await p1.waitForTimeout(4000);
const cam = await ourCam(p1);
console.log('OUR_STATE', JSON.stringify(st), 'CAM', JSON.stringify(cam));
await p1.screenshot({ path: 'scripts/_tone2-ours-base.png' });

await p1.evaluate(() => document.body.classList.add('wb-l4'));
await p1.waitForTimeout(1500);
const look = await p1.evaluate(() => (window.__wbStageLook && window.__wbStageLook.state) ? window.__wbStageLook.state() : null).catch(() => null);
const fx = await p1.evaluate(() => (window.__wbPostFx && window.__wbPostFx.state) ? window.__wbPostFx.state() : null).catch(() => null);
const filt = await p1.evaluate(() => {
  const c = document.getElementById('application-canvas');
  return c ? (c.style.filter || getComputedStyle(c).filter) : null;
});
console.log('L4_LOOK', JSON.stringify(look), 'L4_FX', JSON.stringify(fx && { active: fx.active, vig: fx.now && fx.now.vig, sharp: fx.now && fx.now.sharpness }), 'FILTER', filt);
await p1.screenshot({ path: 'scripts/_tone2-ours-l4.png' });

const p2 = await ctx.newPage();
await p2.goto(OFF, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 300; i++) {
  await p2.waitForTimeout(300);
  const ok = await p2.evaluate(() => !!(window.app && window.app.root)).catch(() => false);
  if (ok) break;
}
await p2.waitForTimeout(15000);
const setRes = await p2.evaluate((c) => {
  try {
    const camc = window.app.root.findComponents('camera')[0];
    camc.entity.setPosition(c.pos[0], c.pos[1], c.pos[2]);
    camc.entity.setRotation(c.rot[0], c.rot[1], c.rot[2], c.rot[3]);
    camc.camera.fov = c.fov;
    return 'ok';
  } catch (e) { return String(e); }
}, cam);
await p2.waitForTimeout(2500);
console.log('OFF_SET', setRes, 'OFF_CAM', JSON.stringify(await p2.evaluate(() => { try { const c = window.app.root.findComponents('camera')[0]; const pos = c.entity.getPosition(); return { pos: [pos.x, pos.y, pos.z], fov: c.camera.fov }; } catch (e) { return null; } }).catch(() => null)));
await p2.screenshot({ path: 'scripts/_tone2-official.png' });
await b.close();
