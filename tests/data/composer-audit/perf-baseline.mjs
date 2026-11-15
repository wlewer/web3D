import { chromium } from 'playwright';
import fs from 'node:fs';
const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const login = await fetch('http://localhost:8000/api/v1/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then(r => r.json());
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-gpu','--ignore-gpu-blocklist','--enable-unsafe-swiftshader','--use-angle=d3d11'] });
const ctx = await browser.newContext({ viewport: { width: 1680, height: 950 } });
await ctx.addInitScript(t => localStorage.setItem('access_token', t), login.data.access_token);
const page = await ctx.newPage();
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForSelector('.sc-root', { timeout: 60000 });
await page.locator('.sc-institem__main').first().click({ timeout: 10000 });
await page.waitForSelector('.sc-transform-panel', { timeout: 120000 });
await page.waitForTimeout(1000);
async function measure(label, ms) {
  await page.evaluate(() => { window.__scRenderStat = { total: 0, skipped: 0, reasons: {} }; });
  const raf = await page.evaluate(async (duration) => new Promise((resolve) => {
    const start = performance.now(); let frames = 0;
    function tick(t) { frames++; if (t - start < duration) requestAnimationFrame(tick); else resolve(frames / ((t - start) / 1000)); }
    requestAnimationFrame(tick);
  }), ms);
  const stats = await page.evaluate(() => window.__scRenderStat);
  return { label, raf, stats };
}
const idle = await measure('idle', 3000);
const c = await page.locator('canvas').boundingBox();
await page.mouse.move(c.x + c.width * .5, c.y + c.height * .5);
await page.mouse.down();
await page.mouse.move(c.x + c.width * .65, c.y + c.height * .48, { steps: 20 });
const moving = await measure('drag', 2000);
await page.mouse.up();
const result = { idle, moving };
fs.writeFileSync('tests/data/composer-audit/perf-baseline.json', JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
await browser.close();
