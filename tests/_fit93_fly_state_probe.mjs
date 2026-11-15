/** 飞行中「相机是否在实体内 / 离脚下地面多高」活体核对（冰河）*/
import { chromium } from 'playwright';
import fs from 'node:fs';
const CAM = { position: [0.9156959454320517, 0.18377952110046158, -2.189399007751799], angles: [-24.27179721080774, 116.82538919161095, 0], distance: 2.659562574247269, fov: 60 };
const q = new URLSearchParams();
q.set('content', '/static-models/converted/%E5%86%B0%E6%B2%B3%E6%9C%9F%E5%93%BA%E4%B9%B3%E5%8A%A8%E7%89%A9%E5%B1%95%E5%8E%85/lod-meta.json');
q.set('collision', '/static-models/converted/%E5%86%B0%E6%B2%B3%E6%9C%9F%E5%93%BA%E4%B9%B3%E5%8A%A8%E7%89%A9%E5%B1%95%E5%8E%85/scene.voxel.json');
q.set('camera', JSON.stringify(CAM));
q.set('noanim', '1');
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=d3d11', '--use-gl=angle', '--enable-webgpu', '--enable-unsafe-swiftshader', '--no-sandbox', '--disable-renderer-backgrounding', '--disable-background-timer-throttling'] });
const logs = [];
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
page.on('console', m => logs.push(m.text()));
await page.goto(`http://127.0.0.1:5173/app/supersplat-viewer26/index.html?${q.toString()}`, { waitUntil: 'domcontentloaded', timeout: 120000 });
for (let i = 0; i < 150; i++) { await page.waitForTimeout(1000); if (logs.some(l => l.includes('restoreCameraState 完成'))) break; }
await page.waitForTimeout(3000);
await page.evaluate(() => window.postMessage({ type: 'wb:set-camera-mode', content: { mode: 'fly' } }, '*'));
await page.waitForTimeout(1500);
const probe = () => page.evaluate(() => {
  const c = window.__wbCam(), C = window.__wbCollision();
  const p = c.p;
  const free = C && C.isFreeAt ? C.isFreeAt(p[0], p[1], p[2]) : null;
  const r = C && C.queryRay ? C.queryRay(p[0], p[1], p[2], 0, -1, 0, 12) : null;
  return { p: p.map(v => +v.toFixed(2)), freeAtCam: free, floorY: r ? +r.y.toFixed(2) : null, aboveFloor: r ? +(p[1] - r.y).toFixed(2) : null, mode: c.mode };
});
const rows = [{ t: 'enter', ...(await probe()) }];
await page.keyboard.down('w');
for (const t of [2, 4, 6, 8]) {
  await page.waitForTimeout(t === 2 ? 2000 : 2000);
  rows.push({ t: `${t}s`, ...(await probe()) });
}
await page.keyboard.up('w');
await page.screenshot({ path: 'logs/_fit93_verify/fly/ice_fly_state.png' });
fs.writeFileSync('logs/_fit93_verify/fly/ice_fly_state.json', JSON.stringify(rows, null, 1));
console.log(rows.map(r => JSON.stringify(r)).join('\n'));
await browser.close();
