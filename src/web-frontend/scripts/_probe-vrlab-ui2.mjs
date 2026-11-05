#!/usr/bin/node
/** 临时取证：新 UI 两态截图（紧凑 / 参数说明展开） */
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const OUT = resolve('test-artifacts');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
await page.goto(`${BASE}/vr-lab?vr=1&orbit=1`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await page.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 180000 });
await sleep(1500);
await page.screenshot({ path: resolve(OUT, 'ui-compact.png') });
await page.getByRole('button', { name: '参数说明' }).click();
await sleep(500);
await page.screenshot({ path: resolve(OUT, 'ui-detail.png') });
const rows = await page.evaluate(() => document.body.innerText.split('\n').filter(Boolean).slice(0, 40));
console.log(rows.join(' | '));
await browser.close();

