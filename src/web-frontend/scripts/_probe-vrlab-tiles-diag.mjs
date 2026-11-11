#!/usr/bin/node
/** 临时取证：?tiles= 模式为什么没 ready（抓页面文案 + 控制台 + 网络失败） */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const BASE = process.env.BASE_URL || 'http://localhost:5173';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const q = 'tiles=%2Fvrlab-tiles%2Fbutterfly8%2Ftiles-manifest.json&pose=0.1697,0.0746,0.7329,-0.3904,-0.1655,-0.0007&fov=22&vr=1&lod=0&cull=0';
const browser = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
const logs = [];
page.on('console', (c) => logs.push(`[${c.type()}] ${c.text()}`.slice(0, 200)));
page.on('pageerror', (e) => logs.push(`[pageerror] ${String(e).slice(0, 200)}`));
page.on('requestfailed', (r) => logs.push(`[reqfail] ${r.url().slice(0, 120)} :: ${r.failure()?.errorText}`));
page.on('response', (r) => { if (r.status() >= 400) logs.push(`[http ${r.status()}] ${r.url().slice(0, 120)}`); });

await page.goto(`${BASE}/vr-lab?${q}`, { waitUntil: 'domcontentloaded', timeout: 60000 });
await sleep(15000);
const st = await page.evaluate(() => ({
  hasLab: !!window.__vrLab,
  bodyTail: document.body.innerText.split('\n').filter(Boolean).slice(-8),
}));
console.log(JSON.stringify(st, null, 2));
console.log('--- logs ---');
for (const l of logs.slice(0, 30)) console.log(l);
await browser.close();
