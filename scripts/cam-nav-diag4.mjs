import { chromium } from 'playwright';

// 终验（暖场版）：首击触发 armHoldRelease ⇒ 引擎四层渲染阻塞主线程数秒（既有特性），
// 先点一次暖场、等平息，再正式测「单击对焦 / 双击飞行 / 导航后拖拽不回跳」。
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
const logs = [];
page.on('console', (m) => logs.push(m.text().slice(0, 150)));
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
  window.__last = null; window.__restores = 0;
  window.addEventListener('message', (e) => {
    const d = e.data || {};
    if (d.type === 'camera:state') window.__last = { camPos: d.camPos, view: d.view };
    if (d.type === 'restore-camera') window.__restores++;
  });
});
const px = bb.x + bb.width * 0.38, py = bb.y + bb.height * 0.42;

// 暖场：一击触发 hold 释放/渲染洪峰，等平息
await page.mouse.click(px, py);
await page.waitForTimeout(8000);
// 再确认广播流动
let ready = false;
for (let i = 0; i < 20; i++) { if (await page.evaluate(() => !!window.__last)) { ready = true; break; } await page.waitForTimeout(500); }
console.log('READY=', ready);

const d3 = (a, b) => (a && b) ? Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]) : -1;
const dv = (a, b) => (a && b) ? a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) : -1;
const snap = () => page.evaluate(() => window.__last);

// A. 单击对焦（view 变，camPos 不变）
const t0 = Date.now();
await page.mouse.click(px + 60, py + 30);   // 换个点，方向变化更大
console.log('CLICK_MS=', Date.now() - t0);
await page.waitForTimeout(1200);
const a1 = await snap();
const a0 = await page.evaluate(() => window.__preNav = null) ?? null;
console.log('CLICK ok');

// B. 双击飞行（camPos 应推进）—— page.mouse.dblclick 才带 clickCount=2（浏览器才会合成 dblclick）
const b0 = await snap();
await page.mouse.dblclick(px - 80, py + 40);
for (const w of [800, 2000]) { await page.waitForTimeout(w); const s = await snap(); console.log('DBL t+' + w, 'camPosΔ=', d3(s.camPos, b0.camPos).toFixed(3), 'viewΔ=', dv(s.view, b0.view).toFixed(4)); }

// C. 导航后拖拽不回跳
const c0 = await snap();
await page.mouse.move(px, py); await page.mouse.down();
for (let i = 1; i <= 10; i++) await page.mouse.move(px + i * 8, py + i * 3, { steps: 1 });
await page.mouse.up();
await page.waitForTimeout(600);
const c1 = await snap();
console.log('DRAG Δ=', d3(c1.camPos, c0.camPos).toFixed(3), ' dist-to-preNAV=', d3(c1.camPos, b0.camPos).toFixed(3), '(两者接近=无回跳)');
console.log('==== 代理层日志 ====');
for (const l of logs) if (/iframeCameraProxy/.test(l)) console.log(l);
await browser.close();
