import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await b.newPage({ viewport: { width: 1200, height: 740 } });
const t0 = Date.now();
const notFound = [];
page.on('response', (resp) => {
  if (resp.status() === 404) notFound.push({ at: Date.now() - t0, url: resp.url().slice(0, 170) });
});
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F70d702d0%2Flod-meta.json&noui=1&wb=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 90; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, count: f.count } : null; });
  if (s && s.p >= 0.99 && s.count > 0) break;
  await page.waitForTimeout(1000);
}
await page.waitForTimeout(2000);
const diagKeys = await page.evaluate(() => { try { return { keys: Object.keys(window.__wbDiag || {}), app: !!(window.__wbDiag && window.__wbDiag.app) }; } catch (e) { return { err: e.message }; } });
console.log('diag:', JSON.stringify(diagKeys));
writeFileSync('tests/out/real-gpu-patterns/walk-before.png', await page.screenshot());
// 点击画布聚焦 → 走
await page.mouse.click(600, 370);
await page.keyboard.down('KeyW');
await page.waitForTimeout(3000);
await page.keyboard.up('KeyW');
await page.keyboard.down('KeyW');
await page.waitForTimeout(3000);
await page.keyboard.up('KeyW');
await page.waitForTimeout(3000);
writeFileSync('tests/out/real-gpu-patterns/walk-after.png', await page.screenshot());
console.log('--- 404 全程 ---');
console.log(notFound.map((x) => `+${x.at} ${x.url.split('/70d702d0/')[1] || x.url}`).join('\n') || '(无)');
await b.close();
