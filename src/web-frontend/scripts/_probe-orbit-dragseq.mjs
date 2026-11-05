// 取证：环绕连拖 4 次，每步截图 + 机位/枢纽，看模型是否「一拖就扫屏」
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = process.argv[2] || '宁夏大学';
const OUT = 'D:/HBuilderProjects/web3D/tests/out';
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await page.locator('.showcase-card', { hasText: KEY }).first().click();
const iframeEl = await page.waitForSelector('iframe', { timeout: 60000 });
const frame = await iframeEl.contentFrame();
for (let i = 0; i < 120; i += 1) {
  const s = await frame.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
  if (s && s.done) break;
  await sleep(1000);
}
await sleep(2500);
const info = () => frame.evaluate(() => {
  const cm = window.__wbCamMgr(); const cam = cm.camera; const sb = window.__wbSceneBound; const V = cam.position.constructor;
  const out = new V(); cam.calcFocusPoint(out);
  return {
    m: window.__wbGlobal().state.cameraMode, d: +cam.distance.toFixed(3),
    p: [cam.position.x, cam.position.y, cam.position.z].map((x) => +x.toFixed(3)),
    a: [cam.angles.x, cam.angles.y].map((x) => +x.toFixed(2)),
    pv: [out.x, out.y, out.z].map((x) => +x.toFixed(3)),
    pvC: +Math.hypot(out.x - sb.center.x, out.y - sb.center.y, out.z - sb.center.z).toFixed(3),
  };
});
console.log('进场 :', JSON.stringify(await info()));
await page.screenshot({ path: `${OUT}/drag-0-entry.png` });
await page.locator('button[aria-label^="环绕"]').first().click();
await sleep(1200);
const fr = await iframeEl.boundingBox();
const cx = fr.x + fr.width * 0.45, cy = fr.y + fr.height * 0.55;
for (let i = 1; i <= 4; i += 1) {
  await page.mouse.move(cx, cy); await page.mouse.down();
  for (let k = 1; k <= 10; k += 1) { await page.mouse.move(cx + 12 * k, cy + 3 * k); await sleep(30); }
  await page.mouse.up();
  await sleep(1300);
  console.log(`拖拽#${i}:`, JSON.stringify(await info()));
  await page.screenshot({ path: `${OUT}/drag-${i}.png` });
}
await browser.close();
