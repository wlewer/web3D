import { chromium } from 'playwright';
import fs from 'node:fs';

const URL = 'http://localhost:5173/admin/scene-composer?scene=7e461ffb-c992-4e8c-8c59-30e98dadfc73';
const login = await fetch('http://localhost:8000/api/v1/auth/login', {
  method: 'POST', headers: { 'Content-Type': 'application/json' },
  body: JSON.stringify({ username: 'admin', password: 'Admin123456' }),
}).then((r) => r.json());
const TOKEN = login?.data?.access_token;
const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--enable-gpu', '--ignore-gpu-blocklist', '--enable-unsafe-swiftshader', '--use-angle=d3d11'],
});
const ctx = await browser.newContext({ viewport: { width: 1680, height: 950 } });
await ctx.addInitScript((tk) => localStorage.setItem('access_token', tk), TOKEN);
const page = await ctx.newPage();
const errors = [];
page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
page.on('pageerror', (e) => errors.push(e.message));
await page.goto(URL, { waitUntil: 'domcontentloaded', timeout: 120000 });
await page.waitForSelector('.sc-root', { timeout: 60000 });
await page.locator('.sc-institem__main').first().click({ timeout: 10000 });
await page.waitForSelector('.sc-transform-panel', { timeout: 120000 });
await page.waitForTimeout(1000);

// Select room first (its target is the default camera target), then pin-select the
// small product with source='canvas' → exercises retargetOrbitToInstance.
await page.locator('.sc-roomcard__main').click({ timeout: 10000 });
await page.waitForTimeout(1600);
const before = await page.evaluate(() => {
  const v = window.__viewer?.current;
  const oc = v?.getOrbitControls?.();
  const cam = v?.getCamera?.();
  return {
    target: oc?.target?.toArray?.() ?? null,
    camera: cam?.position?.toArray?.() ?? null,
  };
});

await page.locator('.sc-pin').first().click({ timeout: 10000 });
await page.waitForTimeout(900);
const after = await page.evaluate(() => {
  const v = window.__viewer?.current;
  const oc = v?.getOrbitControls?.();
  const cam = v?.getCamera?.();
  return {
    target: oc?.target?.toArray?.() ?? null,
    camera: cam?.position?.toArray?.() ?? null,
    selectedPin: document.querySelector('.sc-pin.is-active')?.textContent?.trim() ?? null,
  };
});
const delta = (a, b) => a.map((v, i) => +(v - b[i]).toFixed(4));

// Room lock/unlock from left card
await page.locator('.sc-roomcard__main').click({ timeout: 10000 });
await page.waitForTimeout(500);
const lockBefore = await page.evaluate(() => ({
  label: document.querySelector('.sc-roomcard__ops button')?.getAttribute('aria-label'),
  pref: JSON.parse(localStorage.getItem('web3d:scene-composer:editorPrefs:v1') || '{}').roomAsWorldAnchor,
}));
await page.getByRole('button', { name: '解锁底模调整' }).click({ timeout: 10000 });
await page.waitForTimeout(700);
const lockAfter = await page.evaluate(() => ({
  label: document.querySelector('.sc-roomcard__ops button')?.getAttribute('aria-label'),
  pref: JSON.parse(localStorage.getItem('web3d:scene-composer:editorPrefs:v1') || '{}').roomAsWorldAnchor,
  hud: !!document.querySelector('.sc-transform-panel'),
  hudLock: [...document.querySelectorAll('.sc-transform-panel button')].map((b) => b.textContent?.trim()).find((t) => /解锁|锁定/.test(t || '')),
}));
// restore lock
await page.getByRole('button', { name: '锁定底模为世界基准' }).click({ timeout: 10000 });
await page.waitForTimeout(500);
const lockRestored = await page.evaluate(() => ({
  label: document.querySelector('.sc-roomcard__ops button')?.getAttribute('aria-label'),
  pref: JSON.parse(localStorage.getItem('web3d:scene-composer:editorPrefs:v1') || '{}').roomAsWorldAnchor,
}));

// Orbit/fly camera modes
await page.getByRole('button', { name: '飞行' }).click({ timeout: 10000 });
await page.waitForTimeout(500);
const flyOn = await page.evaluate(() => ({
  active: document.querySelector('.sc-cammode__btn.is-active')?.textContent?.trim(),
  hint: document.querySelector('.sc-cammode')?.parentElement?.innerText.includes('WASD') || false,
}));
await page.keyboard.press('Escape');
await page.waitForTimeout(600);
const flyOff = await page.evaluate(() => document.querySelector('.sc-cammode__btn.is-active')?.textContent?.trim());

// HUD focus button present on a selected product
await page.locator('.sc-institem__main').first().click({ timeout: 10000 });
await page.waitForTimeout(700);
const focusButton = await page.getByRole('button', { name: '聚焦' }).count().catch(() => 0);

const result = {
  before,
  after,
  targetShift: before.target && after.target ? delta(after.target, before.target) : null,
  cameraShift: before.camera && after.camera ? delta(after.camera, before.camera) : null,
  lockBefore,
  lockAfter,
  lockRestored,
  flyOn,
  flyOff,
  focusButton,
  errors,
};
fs.writeFileSync('tests/data/composer-audit/manipulation-result.json', JSON.stringify(result, null, 2));
console.log(JSON.stringify(result, null, 2));
await browser.close();
