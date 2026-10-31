import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const browser = await pw.chromium.launch({ channel: 'chrome', args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForSelector('.showcase-card', { timeout: 60000 });
await page.locator('.showcase-card', { hasText: 'meta浙江科技' }).first().click();
const iframeEl = await page.waitForSelector('iframe', { timeout: 60000 });
const frame = await iframeEl.contentFrame();
for (let i = 0; i < 120; i += 1) {
  const s = await frame.evaluate(() => window.__wbReveal && window.__wbReveal.state()).catch(() => null);
  if (s && s.done) break;
  await sleep(1000);
}
await sleep(2000);
await page.locator('button[aria-label^="飞行"]').first().click();
await sleep(1200);
console.log('dbg =', JSON.stringify(await page.evaluate(() => ({
  msg: window.__wbDbgMsg, mismatch: window.__wbDbgMismatch, set: window.__wbDbgSet, camMode: window.__wbDbgCamMode, render: window.__wbDbgRender,
  iframes: document.querySelectorAll('iframe').length,
}))));
console.log('highlight =', await page.evaluate(() => [...document.querySelectorAll('button[aria-label]')]
  .filter((b) => /^(环绕|飞行)/.test(b.getAttribute('aria-label') || ''))
  .map((b) => `${b.getAttribute('aria-label')}=${getComputedStyle(b).backgroundColor}`).join(' | ')));
await browser.close();
