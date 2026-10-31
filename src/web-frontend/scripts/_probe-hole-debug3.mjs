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
const dbg = await page.evaluate(() => {
  const proxy = [...document.querySelectorAll('div')].find((d) => (d.style.clipPath || '').includes('evenodd'));
  const pr = proxy.getBoundingClientRect();
  const cs = getComputedStyle(proxy);
  return {
    proxyPageRect: { l: +pr.left.toFixed(0), t: +pr.top.toFixed(0), w: +pr.width.toFixed(0), h: +pr.height.toFixed(0) },
    position: cs.position, top: cs.top, left: cs.left, inset: cs.inset,
    transform: cs.transform,
  };
});
console.log(JSON.stringify(dbg, null, 1));
await browser.close();
