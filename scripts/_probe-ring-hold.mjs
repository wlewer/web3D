#!/usr/bin/env node
/** 验证：点击后目标环出现，约 2s 收回；尺寸规则仍按 walkAllowed */
import { chromium } from 'playwright';

const b = await chromium.launch({ headless: false, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const p = await (await b.newContext({ viewport: { width: 1400, height: 900 } })).newPage();
await p.goto('http://localhost:5173/showcase?_wbv=20261119h', { waitUntil: 'domcontentloaded' });
await p.waitForTimeout(3500);
await p.locator('.showcase-card').nth(1).click();
await p.waitForTimeout(26000);

const f = p.frames().find((fr) => fr !== p.mainFrame());
const ringState = () => f.evaluate(() => {
  const all = [...document.querySelectorAll('svg')].map((s) => ({
    cls: s.getAttribute('class') || '',
    disp: s.style.display,
    n: s.querySelectorAll('path').length,
    pd: [...s.querySelectorAll('path')].map((x) => x.style.display || '(inline)'),
  }));
  const cands = [...document.querySelectorAll('svg')].filter((s) =>
    s.style.zIndex === '1' && s.style.pointerEvents === 'none' && s.style.position === 'absolute');
  const ring = cands.map((s) => ({
    disp: s.style.display, n: s.querySelectorAll('path').length,
    pd: [...s.querySelectorAll('path')].map((x) => x.style.display || '(inline)'),
  }))[0] || null;
  return { total: all.length, ring, cands: cands.length };
});
const box = await p.locator('iframe').last().boundingBox();
const cx = box.x + box.width / 2, cy = box.y + box.height * 0.55;

console.log('点前', JSON.stringify(await ringState()));
await p.mouse.click(cx, cy);
await p.waitForTimeout(600);
console.log('点击+0.6s', JSON.stringify(await ringState()));
await p.waitForTimeout(1200);
console.log('点击+1.8s', JSON.stringify(await ringState()));
await p.waitForTimeout(1200);
console.log('点击+3.0s', JSON.stringify(await ringState()));
console.log('hold=', await f.evaluate(() => window.__wbRingHoldMs ?? 'default(2000)'));
await b.close();
