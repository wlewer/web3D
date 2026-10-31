import { chromium } from 'playwright';
import fs from 'node:fs';
import path from 'node:path';

const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const OUT = 'D:/HBuilderProjects/web3D/tests/data/composer-audit';
fs.mkdirSync(OUT, { recursive: true });
const login = await fetch('http://localhost:8000/api/v1/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then((r) => r.json());
const TOKEN = login?.data?.access_token;
if (!TOKEN) throw new Error('login failed');

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--use-angle=d3d11'],
});
const ctx = await browser.newContext({ viewport: { width: 1680, height: 950 }, deviceScaleFactor: 1, locale: 'zh-CN' });
await ctx.addInitScript((tk) => localStorage.setItem('access_token', tk), TOKEN);
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForSelector('.sc-root', { timeout: 60000 });
await page.waitForTimeout(2500);

const initial = await page.evaluate(() => {
  const rect = (s) => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
  return {
    text: document.querySelector('.sc-col--left')?.innerText.slice(0, 2500),
    panelRows: document.querySelectorAll('.sc-objitem').length,
    status: document.querySelector('.sc-publish-pill')?.textContent,
    statusTag: (() => { const el = document.querySelector('.sc-publish-pill'); return el ? { role: el.getAttribute('role'), tag: el.tagName, tabIndex: el.tabIndex, aria: el.getAttribute('aria-label') } : null; })(),
    camOps: Array.from(document.querySelectorAll('.sc-campose__ops > *')).map((el) => ({ tag: el.tagName, cls: el.className, text: el.innerText, rect: (() => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), right: Math.round(r.right), w: Math.round(r.width) }; })() })),
    body: (() => { const el = document.querySelector('.sc-col--right .sc-col__body'); return el ? { sw: el.scrollWidth, cw: el.clientWidth } : null; })(),
    tabs: Array.from(document.querySelectorAll('.sc-col--right .ant-tabs-tab')).map((el) => el.innerText),
  };
});

// Select instance and wait for HUD (model load can take ~30s)
await page.locator('.sc-institem').first().click({ timeout: 15000 });
await page.waitForSelector('.sc-transform-panel', { timeout: 60000 });
await page.waitForTimeout(500);
const hudMetrics = {};
for (const [w, h] of [[1680, 950], [1440, 900], [1366, 768], [1280, 800], [1024, 768]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.waitForTimeout(500);
  hudMetrics[`${w}x${h}`] = await page.evaluate(() => {
    const R = (s) => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
    const hud = R('.sc-transform-panel'); const cam = R('.sc-cammode'); const center = R('.sc-col--center');
    return {
      center, hud, cam,
      overlap: hud && cam ? !((hud.right < cam.x) || (hud.x > cam.right) || (hud.bottom < cam.y) || (hud.y > cam.bottom)) : null,
      outside: hud && center ? hud.x < center.x || hud.right > center.right : null,
      leftClass: document.querySelector('.sc-col--left')?.className,
      rightClass: document.querySelector('.sc-col--right')?.className,
      toolbarRows: R('.sc-toolbar__options')?.h,
    };
  });
}
await page.setViewportSize({ width: 1680, height: 950 });
await page.waitForTimeout(500);

// toolbar accessibility snapshot
const aria = {};
aria.toolbar = await page.locator('.sc-toolbar').ariaSnapshot();
aria.left = await page.locator('.sc-col--left').ariaSnapshot();
aria.right = await page.locator('.sc-col--right').ariaSnapshot();

// Select room, open health, verify 4 panel actions
await page.locator('.sc-col--left').getByText('空间底模').click({ timeout: 5000 }).catch(() => {});
await page.waitForTimeout(400);
const statusBefore = await page.evaluate(() => document.querySelector('.sc-publish-pill')?.textContent || '');
let health = null;
try {
  await page.locator('.sc-publish-pill').click({ timeout: 5000 });
  await page.waitForTimeout(800);
  health = await page.evaluate(() => ({
    text: document.querySelector('.sc-col--right')?.innerText.slice(0, 2500),
    buttons: Array.from(document.querySelectorAll('.sc-col--right button')).map((b) => b.innerText.trim()).filter(Boolean),
  }));
} catch (e) { health = { error: String(e.message).slice(0, 200) }; }

// Click first panel locator
let located = null;
try {
  const locate = page.getByRole('button', { name: /定位面板/ }).first();
  await locate.click({ timeout: 5000 });
  await page.waitForTimeout(800);
  located = await page.evaluate(() => document.querySelector('.sc-col--right')?.innerText.slice(0, 500));
} catch (e) { located = 'FAIL ' + String(e.message).slice(0, 200); }

fs.writeFileSync(path.join(OUT, 'improvements.json'), JSON.stringify({ initial, hudMetrics, aria, statusBefore, health, located, errors }, null, 2));
console.log('INITIAL', JSON.stringify(initial, null, 2));
console.log('HUD', JSON.stringify(hudMetrics, null, 2));
console.log('ARIA TOOLBAR\n' + aria.toolbar.slice(0, 5000));
console.log('STATUS', statusBefore);
console.log('HEALTH', JSON.stringify(health, null, 2));
console.log('LOCATED', located);
console.log('ERRORS', JSON.stringify(errors, null, 2));
await browser.close();
