import { chromium } from 'playwright';
const b = await chromium.launch({ headless: true, channel: 'chrome' });
const ctx = await b.newContext({ viewport: { width: 1500, height: 900 } });
const p = await ctx.newPage();
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1100);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
await p.goto('http://localhost:5173/admin/spatial-composer', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(6000);
console.log('sider?', await p.locator('.ant-layout-sider').count(), 'header?', await p.locator('header').count(), 'iframe?', await p.locator('iframe.sp-embed__frame').count());
await p.screenshot({ path: 'tests/out/spatial/E1-embed.png' });
// iframe 内部加载
const f = p.frameLocator('iframe.sp-embed__frame');
console.log('inner sp-root?', await f.locator('.sp-root').count(), 'canvas?', await f.locator('.sp-viewport canvas').count());
const fb = await p.locator('iframe.sp-embed__frame').boundingBox();
console.log('iframe box', fb);
await b.close();
