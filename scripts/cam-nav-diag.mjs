import { chromium } from 'playwright';

/**
 * e2e：单击=引擎对焦点击点（orbit focus）、双击=飞向点击点（navigateTo）
 * 判据：引擎 camera:state 广播的 camPos/view 在交互后变化；restore-camera 恒 0（代理层不回打）。
 */
const logs = [];
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
page.on('console', (m) => logs.push(m.text()));
page.on('pageerror', (e) => logs.push('[pageerror] ' + e.message));

await page.goto('http://localhost:5173/showcase', { waitUntil: 'networkidle' });
await page.waitForTimeout(3000);
await page.locator('.showcase-card').first().click();
await page.waitForSelector('.sg-modal-iframe', { timeout: 15000 });
const bb = await page.locator('.sg-modal-iframe').first().boundingBox();

let done = false;
const vf = () => page.frames().find((f) => /supersplat-viewer26/.test(f.url()));
for (let i = 0; i < 60; i++) {
  try {
    done = await vf().evaluate(() => {
      const s = window.__wbSkeleton && window.__wbSkeleton.state ? window.__wbSkeleton.state() : null;
      return !!(s && s.done);
    });
    if (done) break;
  } catch { /* */ }
  await page.waitForTimeout(1000);
}
console.log('DONE=', done);
if (!done) { await browser.close(); process.exit(1); }

// 采集引擎相机位姿（ShowcasePage 已订阅 camera:state，主 window 能收到）
await page.evaluate(() => {
  window.__pose = { camPos: null, view: null, restore: 0 };
  window.addEventListener('message', (e) => {
    const d = e.data || {};
    if (d.type === 'camera:state') { window.__pose.camPos = d.camPos; window.__pose.view = d.view; }
    if (d.type === 'restore-camera') window.__pose.restore++;
  });
});
const pose0 = JSON.stringify(await page.evaluate(() => window.__pose.camPos));
const view0 = await page.evaluate(() => window.__pose.view);

const cx = bb.x + bb.width * 0.5, cy = bb.y + bb.height * 0.5;
const dist = (a, b) => (a && b) ? Math.hypot(a[0]-b[0], a[1]-b[1], a[2]-b[2]) : -1;
const viewDiff = (a, b) => (a && b) ? a.reduce((s, v, i) => s + Math.abs(v - b[i]), 0) : -1;

// A. 单击 → 引擎 orbit 对焦（camPos 不一定动，view/朝向应动）
await page.mouse.click(cx, cy);
await page.waitForTimeout(1500);
const p1 = await page.evaluate(() => window.__pose);
console.log('CLICK: camPosΔ=', dist(p1.camPos, JSON.parse(pose0)).toFixed(3), ' viewΔ=', viewDiff(p1.view, view0).toFixed(4));

// B. 双击 → orbit→fly navigateTo（camPos 应明显移动）
await page.mouse.click(cx, cy);
await page.waitForTimeout(80);
await page.mouse.click(cx, cy);
await page.waitForTimeout(2500);
const p2 = await page.evaluate(() => window.__pose);
console.log('DBLCLICK: camPosΔ=', dist(p2.camPos, p1.camPos).toFixed(3), ' viewΔ=', viewDiff(p2.view, p1.view).toFixed(4));
console.log('RESTORE_CAMERA_COUNT=', await page.evaluate(() => window.__pose.restore), '(期望 0：相机移动全部由引擎自己完成)');

// C. 图案面板不被误触发导航：点面板按钮后 camPos 不应飞
await page.evaluate(() => { window.__pose.camPosBeforePanel = window.__pose.camPos; });
const r = await vf().evaluate(() => { const el = document.querySelector('#wb-fx-btn'); if (!el) return null; const b = el.getBoundingClientRect(); return { x: b.left + b.width/2, y: b.top + b.height/2 }; });
if (r) {
  await page.mouse.click(bb.x + r.x, bb.y + r.y);
  await page.waitForTimeout(1200);
  const p3 = await page.evaluate(() => window.__pose);
  console.log('PANEL: camPosΔ=', dist(p3.camPos, p2.camPos).toFixed(3), '(期望 ≈0：面板点击不触发引擎导航)');
}
const errs = logs.filter((l) => /pageerror/.test(l));
console.log('PAGE_ERRORS=', errs.length);
await browser.close();
