/** 清理历次探针遗留在场景里的「联调-*」面板（只删这些；删完核对数量） */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: false, channel: 'chrome', args: ['--use-gl=angle','--use-angle=d3d11','--window-size=1560,940'] });
const ctx = await b.newContext({ viewport: { width: 1500, height: 880 } });
const p = await ctx.newPage();
await p.goto('http://localhost:5173/admin/login', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(1000);
const q = p.locator('text=快速登录').first(); if (await q.count()) { await q.click(); await p.waitForTimeout(1800); }
await p.goto('http://localhost:5173/spatial-editor', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 10; i++) { await p.waitForTimeout(2000); const s = await p.evaluate(() => window.__spViewer?.current?.getStats?.()); if (s?.loaded) break; }
const rows = p.locator('.sp-pane-stack .sp-row', { hasText: '联调-' });
const n = await rows.count();
console.log('found 联调 rows =', n);
for (let i = n - 1; i >= 0; i--) {
  const row = rows.nth(i);
  const del = row.locator('.sp-mini--danger, button[title="移除该项"], button[title="移除该面板"]').first();
  if (await del.count()) { await del.click(); await p.waitForTimeout(600); }
}
await p.waitForTimeout(1200);
console.log('after cleanup 联调 rows =', await p.locator('.sp-pane-stack .sp-row', { hasText: '联调-' }).count());
// 等自动保存落库
await p.waitForTimeout(2000);
await b.close();
