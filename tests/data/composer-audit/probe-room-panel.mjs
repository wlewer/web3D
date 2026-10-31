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
page.on('pageerror', (e) => errors.push(e.message));
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForSelector('.sc-root', { timeout: 60000 });
await page.waitForTimeout(2500);

const before = await page.evaluate(() => {
  const rect = (el) => { const r = el.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height), right: Math.round(r.right), bottom: Math.round(r.bottom) }; };
  const tabs = Array.from(document.querySelectorAll('.sc-col--right .ant-tabs-tab')).map((el) => ({
    text: (el.innerText || '').replace(/\s+/g, ' ').trim(), rect: rect(el), selected: el.classList.contains('ant-tabs-tab-active'),
  }));
  const more = document.querySelector('.sc-col--right .ant-tabs-nav-more');
  const nav = document.querySelector('.sc-col--right .ant-tabs-nav');
  const navWrap = document.querySelector('.sc-col--right .ant-tabs-nav-wrap');
  const ops = Array.from(document.querySelectorAll('.sc-campose__ops > *')).map((el) => ({ text: (el.innerText || '').trim(), rect: rect(el) }));
  const tag = Array.from(document.querySelectorAll('.sc-col--right .ant-tag')).find((el) => /需处理|可补|可以发布/.test(el.textContent || ''));
  const body = document.querySelector('.sc-col--right .sc-col__body');
  return {
    tabs, more: more ? { rect: rect(more), display: getComputedStyle(more).display, visibility: getComputedStyle(more).visibility, opacity: getComputedStyle(more).opacity } : null,
    nav: nav ? { rect: rect(nav), sw: nav.scrollWidth, cw: nav.clientWidth } : null,
    navWrap: navWrap ? { rect: rect(navWrap), sw: navWrap.scrollWidth, cw: navWrap.clientWidth } : null,
    ops,
    body: body ? { rect: rect(body), sw: body.scrollWidth, cw: body.clientWidth } : null,
    tag: tag ? { text: tag.textContent?.trim(), rect: rect(tag), role: tag.getAttribute('role'), tabIndex: tag.tabIndex } : null,
    text: document.querySelector('.sc-col--right')?.innerText.slice(0, 2000),
  };
});

const aria = await page.locator('.sc-col--right').ariaSnapshot();

// click status tag if present
let health = null;
let healthButtons = [];
try {
  const tag = page.locator('.sc-col--right .ant-tag').filter({ hasText: /需处理|可补/ }).first();
  await tag.click({ timeout: 8000 });
  await page.waitForTimeout(700);
  health = await page.locator('.sc-col--right').innerText();
  healthButtons = await page.locator('.sc-col--right button').allInnerTexts();
} catch (e) { health = 'CLICK FAIL ' + e.message.split('\n')[0]; }

// screenshot
const client = await ctx.newCDPSession(page);
try {
  const { data } = await client.send('Page.captureScreenshot', { format: 'png', fromSurface: true });
  fs.writeFileSync(path.join(OUT, '03-room-panel.png'), Buffer.from(data, 'base64'));
} catch (e) { console.log('shot fail', e.message); }

// Switch to '介绍' tab and 展示 to assess content visibility/width.
const tabTexts = {};
for (const label of ['介绍', '展示', '巡航']) {
  try {
    await page.locator('.sc-col--right .ant-tabs-tab', { hasText: label }).click({ timeout: 5000 });
    await page.waitForTimeout(500);
    tabTexts[label] = await page.locator('.sc-col--right').innerText();
  } catch (e) { tabTexts[label] = 'FAIL ' + e.message.split('\n')[0]; }
}

fs.writeFileSync(path.join(OUT, 'room-panel-report.json'), JSON.stringify({ before, aria, health, healthButtons, tabTexts, errors }, null, 2));
console.log('BEFORE', JSON.stringify(before, null, 2));
console.log('ARIA\n' + aria);
console.log('HEALTH\n' + health);
console.log('BUTTONS', JSON.stringify(healthButtons));
console.log('TABS TEXT\n' + JSON.stringify(tabTexts, null, 2).slice(0, 10000));
console.log('ERRORS', errors);
await browser.close();
