import { chromium } from 'playwright';
const b = await chromium.launch({ headless: true, channel: 'chrome' });
const ctx = await b.newContext({ viewport: { width: 1500, height: 900 } });
const p = await ctx.newPage();
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1200);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(2000); }
await p.evaluate(() => localStorage.setItem('sp-theme', 'light'));
await p.goto('http://localhost:5173/admin/spatial-composer', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(5000);
const lib = p.locator('.sp-pane-lib').first();
if (await lib.count()) {
  await lib.evaluate((e) => { e.scrollTop = 0; });
  const clip = await lib.boundingBox();
  if (clip) await p.screenshot({ path: 'tests/out/spatial/B8-lib-light.png', clip });
}
await p.evaluate(() => localStorage.setItem('sp-theme', 'dark'));
await b.close();
console.log('ok');
