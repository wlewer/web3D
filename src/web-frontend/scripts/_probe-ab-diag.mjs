#!/usr/bin/node
/** 临时取证：A/B 两侧亮度与画布尺寸，定位"SSIM 接近 0"的原因 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
const pw = require(process.env.PLAYWRIGHT_CORE
  || 'C:/Users/boston/AppData/Roaming/npm/node_modules/@playwright/cli/node_modules/playwright-core');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const b = await pw.chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-swiftshader'] });
const p = await b.newPage({ viewport: { width: 1600, height: 900 } });
const errs = [];
p.on('pageerror', (e) => errs.push(String(e)));
p.on('console', (m) => { if (m.type() === 'error') errs.push(m.text()); });
const Q = 'ab=1&vr=1&lod=0&model=%2Fvrlab-assets%2Fpusa%2Fpusa-d100.spz&abModel=%2Fvrlab-assets%2Fpusa%2Fpusa-d100.spz&abVr=0';
await p.goto(`http://localhost:5173/vr-lab?${Q}`, { waitUntil: 'domcontentloaded', timeout: 90000 });
await p.waitForFunction(() => window.__vrLab?.ready === true && !window.__vrLab?.stale, undefined, { timeout: 240000 });
await sleep(3000);
const info = await p.evaluate(() => {
  const cs = [...document.querySelectorAll('canvas')].map((c) => ({ w: c.width, h: c.height, cw: c.clientWidth, ch: c.clientHeight, left: c.style.left }));
  return { ab: window.__vrLab.ab(), canvases: cs };
});
console.log(JSON.stringify(info, null, 2));
console.log('errs', errs.slice(0, 3));
await b.close();

