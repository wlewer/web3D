// 揭幕链路时间线取证（扎尕那 CARD=6）
import { chromium } from 'playwright';

const b = await chromium.launch();
const page = await b.newPage({ viewport: { width: 1280, height: 900 } });
const T0 = Date.now();
const logs = [];
page.on('console', (m) => {
  const t = m.text();
  if (/Showcase|wb:|first-frame|viewer-loaded|progress|skeleton|revealPoster/i.test(t)) {
    logs.push('+' + (Date.now() - T0) + 'ms ' + t.slice(0, 120));
  }
});
await page.goto('http://localhost:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(4000);
await page.locator('.showcase-card').nth(6).click();
await page.waitForSelector('.sg-modal-iframe', { timeout: 20000 });
await page.waitForTimeout(32000);
const key = logs.filter((l) => /揭|海报|L1|L2|first-frame|viewer-loaded|progress|起跑|直查/.test(l));
console.log(key.slice(0, 30).join('\n') || '(无关键日志)');
await b.close();