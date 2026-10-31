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
await page.mouse.click(1247, 386);
await sleep(1200);
// 在 iframe 内给 ring 按钮挂 capture 监听（真事件地面真值）
await frame.evaluate(() => {
  window.__ringHits = 0;
  const b = document.querySelector('#wb-fx-pop button[data-fx="ring"]');
  b.addEventListener('pointerdown', () => { window.__ringHits += 1; }, { capture: true });
});
// 真点击 ring 图标中心
await page.mouse.click(1112, 317);
await sleep(300);
const r1 = await frame.evaluate(() => window.__ringHits);
console.log('真点击 ring：按钮 pointerdown 收到', r1, '次');
// 拔掉代理层后再测 elementsFromPoint
const after = await page.evaluate(() => {
  const proxy = [...document.querySelectorAll('div')].find((d) => (d.style.clipPath || '').includes('evenodd'));
  const clones = [...document.querySelectorAll('div')].filter((d) => (d.style.clipPath || '').includes('evenodd'));
  proxy.style.display = 'none';
  const hit = document.elementsFromPoint(1112, 317).map((e) => (e.id || (typeof e.className === 'string' ? e.className : '') || e.tagName).toString().slice(0, 36));
  const all = clones.map((d) => ({ clip: d.style.clipPath.slice(0, 60), pe: getComputedStyle(d).pointerEvents, z: getComputedStyle(d).zIndex }));
  proxy.style.display = '';
  return { hitWithoutProxy: hit.slice(0, 3), proxyCount: clones.length, all };
});
console.log(JSON.stringify(after, null, 1));
await browser.close();
