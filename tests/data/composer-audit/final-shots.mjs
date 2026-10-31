import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/composer-audit';
const login = await fetch('http://localhost:8000/api/v1/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then((r) => r.json());
const TOKEN = login?.data?.access_token;
const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--use-angle=d3d11'],
});
const ctx = await browser.newContext({ viewport: { width: 1680, height: 950 }, deviceScaleFactor: 1, locale: 'zh-CN' });
await ctx.addInitScript((tk) => localStorage.setItem('access_token', tk), TOKEN);
const page = await ctx.newPage();
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForSelector('.sc-root', { timeout: 60000 });
await page.waitForTimeout(1500);
await page.locator('.sc-institem__main').first().click({ timeout: 10000 });
await page.waitForSelector('.sc-transform-panel', { timeout: 120000 });
await page.waitForTimeout(600);
const client = await ctx.newCDPSession(page);
const results = {};
for (const [w, h] of [[1680, 950], [1366, 768], [1024, 768], [768, 900]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.waitForTimeout(700);
  const metrics = await page.evaluate(() => {
    const R = (s) => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
    const hud = R('.sc-transform-panel'); const cam = R('.sc-cammode'); const center = R('.sc-col--center');
    const main = document.querySelector('.sc-toolbar__main');
    return {
      center, hud, cam,
      overlap: hud && cam ? !((hud.right < cam.x) || (hud.x > cam.right) || (hud.bottom < cam.y) || (hud.y > cam.bottom)) : null,
      outside: hud && center ? hud.x < center.x || hud.right > center.right : null,
      mainOverflow: main ? { sw: main.scrollWidth, cw: main.clientWidth } : null,
      left: document.querySelector('.sc-col--left')?.className,
      right: document.querySelector('.sc-col--right')?.className,
      bodyScrollX: document.body.scrollWidth - innerWidth,
    };
  });
  const { data } = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(path.join(OUT, `final-${w}x${h}.png`), Buffer.from(data, 'base64'));
  results[`${w}x${h}`] = metrics;
}
fs.writeFileSync(path.join(OUT, 'final-shots.json'), JSON.stringify(results, null, 2));
console.log(JSON.stringify(results, null, 2));
await browser.close();
