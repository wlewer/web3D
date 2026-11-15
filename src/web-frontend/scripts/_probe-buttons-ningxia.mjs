// 针对用户复现路径（宁夏大学）：idle 漂移 / 飞行拖拽 / 环绕拖拽 / 模式切换栈
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const KEY = process.argv[2] || '宁夏大学';
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
page.on('console', (m) => { const t = m.text(); if (/环绕枢纽|viewer26-bridge|cameraMode/.test(t)) console.log('  [engine]', t.slice(0, 160)); });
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
await sleep(2000);
// 记录模式变化（含赋值栈）
await frame.evaluate(() => {
  window.__modeLog = [];
  const g = window.__wbGlobal();
  g.events.on('cameraMode:changed', (v, p) => {
    window.__modeLog.push({ t: Date.now(), v, p, stack: new Error().stack.split('\n').slice(1, 4).join(' | ') });
  });
});
const pose = () => frame.evaluate(() => {
  const c = window.__wbCam();
  return { p: c.p.map((x) => +x.toFixed(4)), a: c.a.map((x) => +x.toFixed(2)), d: +c.d.toFixed(3), mode: c.mode };
});
const dist = (a, b) => Math.hypot(a.p[0] - b.p[0], a.p[1] - b.p[1], a.p[2] - b.p[2]);
const fr = await iframeEl.boundingBox();
const cx = fr.x + fr.width * 0.45, cy = fr.y + fr.height * 0.55;
const drag = async (dx = 80, dy = 20) => {
  await page.mouse.move(cx, cy); await page.mouse.down();
  for (let k = 1; k <= 8; k += 1) { await page.mouse.move(cx + dx * k / 8, cy + dy * k / 8); await sleep(25); }
  await page.mouse.up(); await sleep(1300);
};
// 1) idle 6s 是否有人在偷转相机
const i0 = await pose(); await sleep(6000); const i1 = await pose();
console.log(`1) idle 6s：Δpos=${dist(i0, i1).toFixed(5)} Δang=${Math.abs(i0.a[1] - i1.a[1]).toFixed(3)}° mode=${i0.mode}→${i1.mode}`);

// 2) 飞行：拖拽应为纯转头（位移=0）
await page.locator('button[aria-label^="飞行"]').first().click(); await sleep(1200);
let a = await pose(); await drag(); let b = await pose();
console.log(`2) 飞行拖拽：Δpos=${dist(a, b).toFixed(4)} Δyaw=${(b.a[1] - a.a[1]).toFixed(2)}° mode=${b.mode} d=${a.d}→${b.d}`);

// 3) 环绕：拖拽应绕枢纽转（位移≈2d·sin(Δ/2)）
await page.locator('button[aria-label^="环绕"]').first().click(); await sleep(1200);
a = await pose(); await drag(); b = await pose();
const theo = 2 * a.d * Math.sin(Math.abs(b.a[1] - a.a[1]) * Math.PI / 360);
console.log(`3) 环绕拖拽：Δpos=${dist(a, b).toFixed(4)} 理论≈${theo.toFixed(4)} Δyaw=${(b.a[1] - a.a[1]).toFixed(2)}° mode=${b.mode}`);

// 4) 连续快速 环绕/飞行/环绕 + 拖拽，看是否「变回飞行」
for (let i = 0; i < 2; i += 1) {
  await page.locator('button[aria-label^="飞行"]').first().click(); await sleep(250);
  await page.locator('button[aria-label^="环绕"]').first().click(); await sleep(250);
}
await sleep(1400);
a = await pose(); await drag(); b = await pose();
const theo2 = 2 * a.d * Math.sin(Math.abs(b.a[1] - a.a[1]) * Math.PI / 360);
console.log(`4) 快速切两次后环绕拖拽：Δpos=${dist(a, b).toFixed(4)} 理论≈${theo2.toFixed(4)} mode=${b.mode}`);

// 5) 父页按钮高亮 vs 引擎真值
const ui = await page.evaluate(() => Array.from(document.querySelectorAll('button[aria-label^="环绕"],button[aria-label^="飞行"]'))
  .map((el) => ({ label: el.getAttribute('aria-label'), pressed: el.getAttribute('aria-pressed'), cls: el.className.split(' ').filter((c) => /active|on|selected/.test(c)).join(' ') })));
console.log('5) 按钮态：', JSON.stringify(ui));
const log = await frame.evaluate(() => window.__modeLog);
console.log('6) 模式切换记录：');
for (const e of log) console.log(`   ${e.p}→${e.v}  ${e.stack.split(' | ').map((s) => s.trim().replace(/https?:\/\/[^\s)]+/g, '')).join(' <- ')}`);
await browser.close();
