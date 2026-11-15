import { chromium } from 'playwright';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await b.newPage({ viewport: { width: 1280, height: 800 } });
await page.goto('http://127.0.0.1:5173/showcase', { waitUntil: 'domcontentloaded' });
await page.waitForTimeout(2500);
await page.evaluate(() => { const c = document.querySelector('.showcase-grid > *'); if (c) c.click(); });
await page.waitForTimeout(10000);
const el = await page.$('iframe[src*="supersplat-viewer26"]');
const frame = await el.contentFrame();
const r = await frame.evaluate(async () => {
  const box = document.querySelector('canvas').getBoundingClientRect();
  const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
  const t0 = performance.now();
  let fast = null;
  try { fast = await window.__wbPickAt(cx, cy, true); } catch (e) { fast = 'ERR:' + e.message; }
  const ms = Math.round(performance.now() - t0);
  return { fast: fast && fast.position ? { x: +fast.position.x.toFixed(1), y: +fast.position.y.toFixed(1), z: +fast.position.z.toFixed(1) } : fast, ms };
});
console.log('fast 拾取(画布中心):', JSON.stringify(r));
await b.close();
