// 官方 viewer 同机位帧（?debug 暴露 setCameraState）
import { chromium } from 'playwright';
const RAW = '/static-models/ztx/11/19-25/22/%E5%8C%97%E4%BA%AC%E5%8D%81%E4%B8%89%E9%99%B5%E6%B0%B4%E5%BA%93%E7%BA%AA%E5%BF%B5%E7%A2%91.sog';
const CAM = { position: [12.573504128052852, 8.209434520936046, -13.177869718860109], angles: [-17.501293043884434, 138.59995209461255, 0], distance: 43.306367698960706, fov: 75, vfov: 38.72093023255814, mode: 'orbit' };
const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })).newPage();
await p.goto('http://localhost:5173/app/supersplat-viewer-official/index.html?content=' + RAW + '&debug', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 300; i++) { await p.waitForTimeout(300); const ok = await p.evaluate(() => !!(window.app && window.app.root)).catch(() => false); if (ok) break; }
await p.waitForTimeout(15000);
const has = await p.evaluate(() => typeof window.setCameraState);
console.log('API', has);
if (has === 'function') {
  const r = await p.evaluate((c) => { try { window.setCameraState(c); const cam=window.app.root.findComponents('camera')[0].camera; cam.horizontalFov=false; cam.fov=38.72093023255814; return 'ok'; } catch (e) { return String(e); } }, CAM);
  await p.waitForTimeout(2500);
  console.log('SET', r, JSON.stringify(await p.evaluate(() => window.getCameraState()).catch(() => null)));
  await p.evaluate(() => { const el = document.getElementById('sse-debug-panel'); if (el) el.style.display = 'none'; });
}
await p.waitForTimeout(800);
await p.screenshot({ path: 'scripts/_tone-final-official.png' });
await b.close();
