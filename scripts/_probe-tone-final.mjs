// 修复后校验：同机位 我方L4(原色) vs 官方 viewer；同时验证 L4 不再套任何 filter/postfx
import { chromium } from 'playwright';

const RAW = '/static-models/ztx/11/19-25/22/%E5%8C%97%E4%BA%AC%E5%8D%81%E4%B8%89%E9%99%B5%E6%B0%B4%E5%BA%93%E7%BA%AA%E5%BF%B5%E7%A2%91.sog';
const CAM = { position: [12.573504128052852, 8.209434520936046, -13.177869718860109], angles: [-17.501293043884434, 138.59995209461255, 0], distance: 43.306367698960706, fov: 75, vfov: 38.72093023255814, mode: 'orbit' };
const CAMQ = encodeURIComponent(JSON.stringify(CAM));
const OUR = 'http://localhost:5173/app/supersplat-viewer26/index.html?content=' + RAW + '&camera=' + CAMQ;
const OFF = 'http://localhost:5173/app/supersplat-viewer-official/index.html?content=' + RAW;
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const ctx = await b.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 });

const p1 = await ctx.newPage();
await p1.goto(OUR, { waitUntil: 'domcontentloaded' });
let st = null;
for (let i = 0; i < 400; i++) {
  await p1.waitForTimeout(300);
  st = await p1.evaluate(() => {
    const sk = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
    return sk ? { count: sk.count, frame: sk.contentFrame, phase: sk.phase } : null;
  }).catch(() => null);
  if (st && st.count > 0 && st.frame) break;
}
await p1.waitForTimeout(4000);
await p1.screenshot({ path: 'scripts/_tone-final-ours-base.png' });
const info0 = await p1.evaluate(() => ({
  filter: getComputedStyle(document.getElementById('application-canvas')).filter,
  look: window.__wbStageLook && window.__wbStageLook.state ? window.__wbStageLook.state() : null,
  postfx: window.__wbPostFx ? { installed: window.__wbPostFx.installed, reason: window.__wbPostFx.reason } : null,
  cls: document.body.className,
}));
console.log('OURS_BASE', JSON.stringify(st), JSON.stringify(info0));

await p1.evaluate(() => document.body.classList.add('wb-l4'));
await p1.waitForTimeout(1200);
const info1 = await p1.evaluate(() => ({
  filter: getComputedStyle(document.getElementById('application-canvas')).filter,
  inline: document.getElementById('application-canvas').style.filter,
  look: window.__wbStageLook && window.__wbStageLook.state ? window.__wbStageLook.state() : null,
  postfx: window.__wbPostFx ? { installed: window.__wbPostFx.installed, reason: window.__wbPostFx.reason } : null,
  after: getComputedStyle(document.body, '::after').content,
  before: getComputedStyle(document.body, '::before').content,
}));
console.log('OURS_L4', JSON.stringify(info1));
await p1.screenshot({ path: 'scripts/_tone-final-ours-l4.png' });

const p2 = await ctx.newPage();
await p2.goto(OFF, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 300; i++) {
  await p2.waitForTimeout(300);
  const ok = await p2.evaluate(() => !!(window.app && window.app.root)).catch(() => false);
  if (ok) break;
}
await p2.waitForTimeout(15000);
const setRes = await p2.evaluate((c) => {
  try { window.setCameraState(c); return 'ok'; } catch (e) { return String(e); }
}, CAM);
await p2.waitForTimeout(3000);
console.log('OFFICIAL_SET', setRes, JSON.stringify(await p2.evaluate(() => { try { return window.getCameraState(); } catch (e) { return null; } })));
await p2.screenshot({ path: 'scripts/_tone-final-official.png' });
await b.close();
