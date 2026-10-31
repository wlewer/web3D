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
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--use-angle=d3d11', '--disable-dev-shm-usage'],
});
const ctx = await browser.newContext({ viewport: { width: 1680, height: 950 }, deviceScaleFactor: 1, locale: 'zh-CN' });
await ctx.addInitScript((tk) => localStorage.setItem('access_token', tk), TOKEN);
const page = await ctx.newPage();
const logs = [];
const errors = [];
page.on('console', (m) => { logs.push(`[${m.type()}] ${m.text()}`); if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push('PAGEERROR ' + e.message));

const t0 = Date.now();
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForSelector('.sc-root', { timeout: 60000 });
await page.waitForTimeout(1200);

// Wait for loading toast to disappear or 60s, record model-ready timing.
let tLoadingGone = null;
for (let i = 0; i < 120; i += 1) {
  const loadingText = await page.evaluate(() => {
    const t = document.body.innerText;
    const m = t.match(/加载模型数据[^\n]*/);
    return m ? m[0] : null;
  });
  if (!loadingText) { tLoadingGone = Date.now() - t0; break; }
  await page.waitForTimeout(500);
}

// Resource timings (largest).
const resources = await page.evaluate(() => performance.getEntriesByType('resource').map((r) => ({
  name: r.name, type: r.initiatorType, dur: Math.round(r.duration), transfer: r.transferSize, decoded: r.decodedBodySize,
})).sort((a, b) => (b.transfer + b.decoded) - (a.transfer + a.decoded)).slice(0, 25));

// Idle FPS, no screenshots, 4s.
await page.waitForTimeout(1000);
const fps = await page.evaluate(async () => {
  let frames = 0; const start = performance.now(); let last = start; const gaps = [];
  await new Promise((resolve) => {
    const tick = (t) => { frames += 1; gaps.push(t - last); last = t; if (t - start < 4000) requestAnimationFrame(tick); else resolve(); };
    requestAnimationFrame(tick);
  });
  gaps.shift();
  const s = gaps.sort((a, b) => a - b);
  return { fps: frames / 4, p50: s[Math.floor(s.length * .5)], p95: s[Math.floor(s.length * .95)], max: Math.max(...s), samples: gaps.length };
});

// Select first instance.
await page.locator('.sc-institem').first().click({ timeout: 20000 });
await page.waitForTimeout(1000);

const selectedLabels = () => page.evaluate(() => {
  const groups = Array.from(document.querySelectorAll('.sc-toolbar__options .ant-segmented'));
  return groups.map((g) => ({
    group: (g.innerText || '').replace(/\s+/g, ' ').trim(),
    selected: (g.querySelector('.ant-segmented-item-selected')?.innerText || '').replace(/\s+/g, ' ').trim(),
  }));
});

const keyResults = { before: await selectedLabels(), steps: [] };
for (const key of ['2', 'g', 'r', 's', '3', '1', 'x', 'v', 'n', 'p', 't', 'i', 'h', 'Escape']) {
  await page.keyboard.press(key);
  await page.waitForTimeout(220);
  keyResults.steps.push({
    key,
    groups: await selectedLabels(),
    options: (await page.locator('.sc-toolbar__options').innerText()).replace(/\s+/g, ' ').trim().slice(0, 260),
    activeElement: await page.evaluate(() => ({ tag: document.activeElement?.tagName, cls: (document.activeElement?.className || '').toString().slice(0, 80) })),
  });
}
// Return to select tool, select instance again.
await page.keyboard.press('v');
await page.waitForTimeout(400);
await page.locator('.sc-institem').first().click({ timeout: 10000 });
await page.waitForTimeout(600);

// Delete key behavior: does selected item disappear?
const beforeDelete = await page.evaluate(() => ({ count: document.querySelectorAll('.sc-institem').length, right: document.querySelector('.sc-col--right')?.innerText.slice(0, 80) }));
await page.keyboard.press('Delete');
await page.waitForTimeout(800);
const afterDelete = await page.evaluate(() => ({ count: document.querySelectorAll('.sc-institem').length, right: document.querySelector('.sc-col--right')?.innerText.slice(0, 80) }));

// Accessible names / roles on toolbar and inspector.
const toolbarAria = await page.locator('.sc-toolbar').ariaSnapshot().catch((e) => 'ARIA FAIL: ' + e.message);
const rightAria = await page.locator('.sc-col--right').ariaSnapshot().catch((e) => 'ARIA FAIL: ' + e.message);
const leftAria = await page.locator('.sc-col--left').ariaSnapshot().catch((e) => 'ARIA FAIL: ' + e.message);

// Button names with no computed accessible text/aria/title.
const unnamed = await page.evaluate(() => Array.from(document.querySelectorAll('button,[role="button"],[role="tab"],[role="radio"]')).filter((el) => {
  const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0;
}).map((el) => {
  const name = (el.getAttribute('aria-label') || el.getAttribute('title') || el.innerText || '').replace(/\s+/g, ' ').trim();
  const r = el.getBoundingClientRect();
  return { name, tag: el.tagName, role: el.getAttribute('role'), cls: (el.className || '').toString().slice(0, 90), w: Math.round(r.width), h: Math.round(r.height), describedby: el.getAttribute('aria-describedby'), tabIndex: el.tabIndex };
}).filter((x) => !x.name).slice(0, 80));

// Form controls lacking accessible name.
const controls = await page.evaluate(() => Array.from(document.querySelectorAll('input, textarea, select, [role="switch"], [role="slider"]')).filter((el) => {
  const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0;
}).map((el) => {
  const r = el.getBoundingClientRect();
  return {
    tag: el.tagName, type: el.getAttribute('type'), role: el.getAttribute('role'),
    aria: el.getAttribute('aria-label'), labelledby: el.getAttribute('aria-labelledby'),
    placeholder: el.getAttribute('placeholder'), value: el.value?.slice(0, 30),
    box: { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) },
    parentText: (el.parentElement?.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 80),
  };
}));

// Status tag keyboard semantics.
const statusTag = await page.evaluate(() => {
  const tag = Array.from(document.querySelectorAll('.ant-tag')).find((el) => /需处理/.test(el.textContent || ''));
  if (!tag) return null;
  return { tag: tag.tagName, role: tag.getAttribute('role'), tabIndex: tag.tabIndex, text: tag.textContent, style: tag.getAttribute('style') };
});

// Click status -> health list. Then report.
let health = null;
try {
  await page.locator('.ant-tag').filter({ hasText: /需处理/ }).click({ timeout: 10000 });
  await page.waitForTimeout(800);
  health = await page.locator('.sc-col--right').innerText();
} catch (e) { health = 'HEALTH CLICK FAIL ' + e.message.split('\n')[0]; }

// Publish modal blocking list, then cancel.
let publishModal = null;
try {
  await page.getByRole('button', { name: '发布' }).click({ timeout: 10000 });
  await page.waitForTimeout(700);
  const modal = page.locator('.ant-modal').last();
  publishModal = await modal.innerText().catch(() => null);
  if (publishModal) await page.locator('.ant-modal .ant-btn').filter({ hasText: '知道了' }).click({ timeout: 5000 }).catch(() => {});
} catch (e) { publishModal = 'PUBLISH CLICK FAIL ' + e.message.split('\n')[0]; }

// Overlap/clipping of right camera controls at 1680.
const clipping = await page.evaluate(() => {
  const panel = document.querySelector('.sc-col--right')?.getBoundingClientRect();
  const body = document.querySelector('.sc-col--right .sc-col__body')?.getBoundingClientRect();
  const buttons = Array.from(document.querySelectorAll('.sc-campose__ops button')).map((b) => {
    const r = b.getBoundingClientRect(); return { text: b.innerText, x: Math.round(r.x), right: Math.round(r.right), w: Math.round(r.width), visible: r.left >= (body?.left ?? 0) && r.right <= (body?.right ?? innerWidth) };
  });
  return { panel: panel && { left: panel.left, right: panel.right }, body: body && { left: body.left, right: body.right }, buttons };
});

// 1366 and 1280 widths
const widths = {};
for (const [w, h] of [[1366, 768], [1280, 800], [1180, 800]]) {
  await page.setViewportSize({ width: w, height: h });
  await page.waitForTimeout(500);
  widths[`${w}x${h}`] = await page.evaluate(() => {
    const b = (s) => { const el = document.querySelector(s); const r = el?.getBoundingClientRect(); return r ? { x: Math.round(r.x), w: Math.round(r.width), h: Math.round(r.height) } : null; };
    return { center: b('.sc-col--center'), optionsH: b('.sc-toolbar__options')?.h, mainOverflow: (() => { const el = document.querySelector('.sc-toolbar__main'); return el ? el.scrollWidth > el.clientWidth : null; })() };
  });
}

fs.writeFileSync(path.join(OUT, 'interaction-report.json'), JSON.stringify({
  load: { tLoadingGone }, fps, resources, keyResults, delete: { before: beforeDelete, after: afterDelete },
  unnamed, controls, statusTag, health, publishModal, clipping, widths, toolbarAria, rightAria, leftAria,
  errors, logsTail: logs.slice(-80),
}, null, 2));

console.log('LOAD', { tLoadingGone });
console.log('FPS', JSON.stringify(fps));
console.log('RESOURCES', JSON.stringify(resources.slice(0, 12), null, 2));
console.log('KEYS', JSON.stringify(keyResults, null, 2));
console.log('DELETE', JSON.stringify({ before: beforeDelete, after: afterDelete }));
console.log('UNNAMED', JSON.stringify(unnamed, null, 2));
console.log('CONTROLS', JSON.stringify(controls, null, 2));
console.log('STATUS', JSON.stringify(statusTag));
console.log('HEALTH', health);
console.log('PUBLISH', publishModal);
console.log('CLIPPING', JSON.stringify(clipping, null, 2));
console.log('WIDTHS', JSON.stringify(widths, null, 2));
console.log('TOOLBAR ARIA\n' + toolbarAria.slice(0, 5000));
console.log('RIGHT ARIA\n' + rightAria.slice(0, 5000));
console.log('LEFT ARIA\n' + leftAria.slice(0, 3000));
console.log('ERRORS', JSON.stringify(errors, null, 2));
await browser.close();
