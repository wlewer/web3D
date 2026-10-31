import { chromium } from 'playwright';

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
await page.goto('http://localhost:5173/showcase', { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);
await page.locator('.showcase-card').first().click();
await page.waitForSelector('.sg-modal-iframe', { timeout: 15000 });
const bb = await page.locator('.sg-modal-iframe').first().boundingBox();

let done = false;
const vf = () => page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
for (let i = 0; i < 60; i++) {
  try { done = await vf().evaluate(() => { const s = window.__wbSkeleton?.state?.(); return !!(s && s.done); }); if (done) break; } catch { /* */ }
  await page.waitForTimeout(1000);
}
console.log('DONE=', done);

await page.evaluate(() => {
  window.__samples = [];
  window.addEventListener('message', (e) => {
    const d = e.data || {};
    if (d.type === 'camera:state') window.__samples.push({ t: performance.now(), camPos: d.camPos });
    if (d.type === 'restore-camera') window.__restores = (window.__restores || 0) + 1;
  });
});

const px = bb.x + bb.width * 0.38, py = bb.y + bb.height * 0.42; // 偏左上，避开光轴中心
const snap = () => page.evaluate(() => window.__samples.slice(-1)[0]?.camPos ?? null);

// A. 单击偏移点
const s0 = await snap();
await page.mouse.click(px, py);
await page.waitForTimeout(300);
const s1a = await snap(); await page.waitForTimeout(1400);
const s1b = await snap();
const d3 = (a, b) => (a && b) ? Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]) : -1;
console.log('CLICK  camPos Δ(0.3s)=', d3(s1a, s0).toFixed(3), ' Δ(1.7s)=', d3(s1b, s0).toFixed(3));

// B. 双击偏移点
await page.waitForTimeout(500);
const s2 = await snap();
await page.mouse.click(px, py);
await page.waitForTimeout(60);
await page.mouse.click(px, py);
for (const wait of [500, 1000, 2000, 3000]) {
  await page.waitForTimeout(wait);
  const s = await snap();
  console.log('DBL    t+' + wait + 'ms camPos Δ=', d3(s, s2).toFixed(3));
}
console.log('RESTORES=', await page.evaluate(() => window.__restores || 0));
await browser.close();
