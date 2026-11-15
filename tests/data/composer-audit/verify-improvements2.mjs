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
await page.waitForTimeout(1500);

const initial = await page.evaluate(() => {
  const byText = (s) => Array.from(document.querySelectorAll(s)).map((el) => el.textContent?.trim()).filter(Boolean);
  return {
    leftText: document.querySelector('.sc-col--left')?.innerText.slice(0, 2500),
    panels: document.querySelectorAll('.sc-objitem').length,
    status: document.querySelector('.sc-publish-pill')?.textContent?.replace(/\s+/g, ' ').trim(),
    statusMeta: (() => { const el = document.querySelector('.sc-publish-pill'); return el ? { tag: el.tagName, role: el.getAttribute('role'), tabIndex: el.tabIndex, aria: el.getAttribute('aria-label') } : null; })(),
    toolRadioText: byText('.sc-toolbar__tools .ant-segmented-item'),
    instanceButtons: Array.from(document.querySelectorAll('.sc-institem button')).map((b) => b.getAttribute('aria-label') || b.innerText),
  };
});

// click instance main
await page.locator('.sc-institem__main').first().click({ timeout: 15000 });
console.log('selected instance');
const t0 = Date.now();
await page.waitForSelector('.sc-transform-panel', { timeout: 120000 });
const hudWaitMs = Date.now() - t0;
await page.waitForTimeout(400);

const hudMetrics = {};
for (const [w, h] of [[1680, 950], [1440, 900], [1366, 768], [1280, 800], [1024, 768]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.waitForTimeout(600);
  hudMetrics[`${w}x${h}`] = await page.evaluate(() => {
    const R = (s) => { const el = document.querySelector(s); if (!el) return null; const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
    const hud = R('.sc-transform-panel'); const cam = R('.sc-cammode'); const center = R('.sc-col--center');
    return {
      center, hud, cam,
      overlap: hud && cam ? !((hud.right < cam.x) || (hud.x > cam.right) || (hud.bottom < cam.y) || (hud.y > cam.bottom)) : null,
      outside: hud && center ? hud.x < center.x || hud.right > center.right : null,
      leftClass: document.querySelector('.sc-col--left')?.className,
      rightClass: document.querySelector('.sc-col--right')?.className,
      hudRows: hud ? Math.round(hud.h / 34) : null,
      optionsH: R('.sc-toolbar__options')?.h,
    };
  });
}
await page.setViewportSize({ width: 1680, height: 950 });
await page.waitForTimeout(600);

// right panel room ops clipping
await page.locator('.sc-roomcard__main').click({ timeout: 10000 });
await page.waitForTimeout(500);
const room = await page.evaluate(() => {
  const R = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), right: Math.round(r.right), w: Math.round(r.width) }; };
  const body = document.querySelector('.sc-col--right .sc-col__body');
  return {
    status: document.querySelector('.sc-publish-pill')?.textContent?.replace(/\s+/g, ' ').trim(),
    statusMeta: (() => { const el = document.querySelector('.sc-publish-pill'); return el ? { tag: el.tagName, role: el.getAttribute('role'), tabIndex: el.tabIndex, aria: el.getAttribute('aria-label') } : null; })(),
    ops: Array.from(document.querySelectorAll('.sc-campose__ops > *')).map((el) => ({ tag: el.tagName, cls: el.className, text: el.textContent?.trim(), rect: R(el) })),
    body: body ? { sw: body.scrollWidth, cw: body.clientWidth, overflow: body.scrollWidth > body.clientWidth + 1 } : null,
  };
});

// panel list selection
let panelSelection = null;
try {
  await page.locator('.sc-objitem__main').first().click({ timeout: 10000 });
  await page.waitForTimeout(700);
  panelSelection = await page.evaluate(() => ({
    right: document.querySelector('.sc-col--right')?.innerText.slice(0, 600),
    active: document.querySelectorAll('.sc-objitem.is-active').length,
  }));
} catch (e) { panelSelection = 'FAIL ' + String(e.message).slice(0, 200); }

// accessibility snapshots
const aria = {
  toolbar: await page.locator('.sc-toolbar').ariaSnapshot(),
  left: await page.locator('.sc-col--left').ariaSnapshot(),
};
const unnamed = await page.evaluate(() => Array.from(document.querySelectorAll('button,[role="button"],[role="switch"]')).filter((el) => {
  const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0;
}).map((el) => {
  const name = (el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || '').trim();
  return { name, tag: el.tagName, cls: (el.className || '').toString().slice(0, 80) };
}).filter((x) => !x.name).slice(0, 40));

fs.writeFileSync(path.join(OUT, 'improvements2.json'), JSON.stringify({ initial, hudWaitMs, hudMetrics, room, panelSelection, aria, unnamed, errors }, null, 2));
console.log('INITIAL', JSON.stringify(initial, null, 2));
console.log('HUD_WAIT_MS', hudWaitMs);
console.log('HUD', JSON.stringify(hudMetrics, null, 2));
console.log('ROOM', JSON.stringify(room, null, 2));
console.log('PANEL', JSON.stringify(panelSelection, null, 2));
console.log('UNNAMED', JSON.stringify(unnamed, null, 2));
console.log('ARIA TOOLBAR\n' + aria.toolbar.slice(0, 4000));
console.log('ARIA LEFT\n' + aria.left.slice(0, 5000));
console.log('ERRORS', JSON.stringify(errors, null, 2));
await browser.close();
