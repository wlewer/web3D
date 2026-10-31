import { chromium } from 'playwright';
const BASE = 'http://127.0.0.1:5173/app/supersplat-viewer26/index.html';
const LOD = '/static-models/supersplat/70d702d0/lod-meta.json';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await b.newPage({ viewport: { width: 1200, height: 720 } });
await page.goto(`${BASE}?content=${encodeURIComponent(LOD)}&noui=1&debug=1`, { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 40; i++) {
  const ok = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return !!(f && f.progress >= 1 && (f.pendingNow||0) === 0); });
  if (ok) break; await page.waitForTimeout(1000);
}
await page.waitForTimeout(2000);

for (let n = 1; n <= 3; n++) {
  await page.waitForTimeout(2500);
  const t0 = Date.now();
  await page.mouse.dblclick(700, 320); // 偏中心点击，避免正中心 focus 不动
  let latency = -1;
  for (let i = 0; i < 100; i++) {
    await page.waitForTimeout(50);
    const moved = await page.evaluate(() => {
      const c = window.getCameraState();
      return c && typeof c.distance === 'number' ? c.distance : null;
    });
    // 相机 distance 开始变化 = flyTo transition 启动
    if (moved !== null && Math.abs(moved - (page._lastDist ?? moved)) > 0.05) { latency = Date.now() - t0; break; }
    page._lastDist = moved;
  }
  const d = await page.evaluate(() => window.getCameraState().distance);
  console.log(`双击#${n}: 相机启动延迟=${latency}ms, 当前 distance=${d.toFixed(1)}`);
}
await b.close();
