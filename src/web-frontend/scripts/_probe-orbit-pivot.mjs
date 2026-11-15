// 校验环绕枢轴：引擎自带 calcFocusPoint 对比 sceneBound.center
// 用法：node scripts/_probe-orbit-pivot.mjs ["卡片关键字"]
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const KEY = process.argv[2] || '宁夏大学';
const BASE = 'http://127.0.0.1:5173';
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto(`${BASE}/showcase`, { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await page.locator('.showcase-card', { hasText: KEY }).first().click();
const iframeEl = await page.waitForSelector('iframe', { timeout: 60000 });
const frame = await iframeEl.contentFrame();
for (let i = 0; i < 120; i += 1) {
  const s = await frame.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
  if (s && s.done) break;
  await sleep(1000);
}
await sleep(2000);
const fr = await iframeEl.boundingBox();
const cx = fr.x + fr.width * 0.45;
const cy = fr.y + fr.height * 0.55;

const info = () => frame.evaluate(() => {
  const cm = window.__wbCamMgr();
  const cam = cm.camera;
  const V = cam.position.constructor;
  const out = new V();
  cam.calcFocusPoint(out);
  const sb = window.__wbSceneBound;
  const c = sb && sb.center ? [sb.center.x, sb.center.y, sb.center.z] : null;
  const d3 = (a, b) => (a && b ? Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) : null);
  const pivot = [out.x, out.y, out.z];
  return {
    mode: window.__wbGlobal().state.cameraMode,
    d: +cam.distance.toFixed(4),
    pos: [cam.position.x, cam.position.y, cam.position.z].map((x) => +x.toFixed(3)),
    angles: [cam.angles.x, cam.angles.y, cam.angles.z].map((x) => +x.toFixed(2)),
    pivot: pivot.map((x) => +x.toFixed(3)),
    center: c ? c.map((x) => +x.toFixed(3)) : null,
    pivotToCenter: c ? +d3(pivot, c).toFixed(3) : null,
    boundHalfExtents: sb && sb.halfExtents ? [sb.halfExtents.x, sb.halfExtents.y, sb.halfExtents.z].map((x) => +x.toFixed(3)) : null,
  };
});

console.log(`\n===== 枢轴校验：${KEY} =====`);
console.log('  进场：', await info());
await page.locator('button[aria-label^="环绕"]').first().click();
await sleep(1300);
console.log('  点环绕：', await info());
for (let i = 1; i <= 3; i += 1) {
  await page.mouse.move(cx, cy);
  await page.mouse.down();
  for (let k = 1; k <= 6; k += 1) { await page.mouse.move(cx + 10 * k, cy + 5 * k); await sleep(20); }
  await page.mouse.up();
  await sleep(1200);
  console.log(`  拖拽#${i}：`, await info());
}
await browser.close();
