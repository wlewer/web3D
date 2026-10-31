// 回归：showcase 里（a）viewer 区拖拽/滚轮仍驱动相机（转发逻辑未误伤）（b）时长圆钮真点循环
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.addInitScript(() => { try { localStorage.setItem('wb:fxdur', '30'); } catch (e) {} });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 30000 });
await page.locator('.showcase-card', { hasText: '西红柿' }).first().click();
const iframeEl = await page.waitForSelector('iframe', { timeout: 30000 });
const frame = await iframeEl.contentFrame();
let s = null;
for (let i = 0; i < 60; i += 1) { s = await frame.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null); if (s && s.done) break; await sleep(2000); }
const camPos = () => frame.evaluate(() => {
  const app = getApplication();
  const cam = app.root.findComponents('camera')[0];
  const p = cam.entity.getPosition();
  return [p.x, p.y, p.z].map((v) => +v.toFixed(2));
});
const c0 = await camPos();
// 拖拽（viewer 中心，远离面板区）
await page.mouse.move(600, 400);
await page.mouse.down();
await page.mouse.move(700, 440, { steps: 8 });
await page.mouse.up();
await sleep(900);
const c1 = await camPos();
// 滚轮（viewer 中心）
await page.mouse.move(600, 400);
await page.mouse.wheel(0, -400);
await sleep(900);
const c2 = await camPos();
const dragMoved = Math.hypot(c1[0] - c0[0], c1[1] - c0[1], c1[2] - c0[2]);
const wheelMoved = Math.hypot(c2[0] - c1[0], c2[1] - c1[1], c2[2] - c1[2]);
console.log(`拖拽位移=${dragMoved.toFixed(2)}（>0.1 ✓）滚轮位移=${wheelMoved.toFixed(2)}（>0.1 ✓）`);
// 时长圆钮：读当前标签 → 真点 → 标签应循环（30s→auto 或 auto→8s）
const dur = await page.evaluate(() => {
  const f = document.querySelector('iframe');
  const fr = f.getBoundingClientRect();
  const b = f.contentDocument.querySelector('#wb-fx-dur');
  const r = b.getBoundingClientRect();
  return { x: fr.left + r.left + r.width / 2, y: fr.top + r.top + r.height / 2, label: b.textContent.trim() };
});
await page.mouse.click(dur.x, dur.y);
await sleep(900);
const dur2 = await frame.evaluate(() => document.querySelector('#wb-fx-dur').textContent.trim());
console.log(`时长钮: ${dur.label} → ${dur2}（应变化）`);
const ok = dragMoved > 0.1 && wheelMoved > 0.1 && dur2 !== dur.label;
console.log(ok ? '✅ 相机交互与时长钮回归通过' : '❌ 回归失败');
await browser.close();
process.exit(ok ? 0 : 1);
