import { chromium } from 'playwright';
import { writeFileSync } from 'node:fs';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await b.newPage({ viewport: { width: 1200, height: 740 } });
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F70d702d0%2Flod-meta.json&noui=1&wb=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 90; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, count: f.count } : null; });
  if (s && s.p >= 0.99 && s.count > 0) break;
  await page.waitForTimeout(1000);
}
await page.waitForTimeout(2000);
// 同机位：0.55 观察窗（图案/填充中态）vs 终态
await page.evaluate(() => { window.__wbOctreeFx.setProgress(0.55); });
await page.waitForTimeout(1500);
writeFileSync('tests/out/real-gpu-patterns/mid-055.png', await page.screenshot());
await page.evaluate(() => { window.__wbOctreeFx.setProgress(1); });
await page.waitForTimeout(1500);
writeFileSync('tests/out/real-gpu-patterns/mid-end.png', await page.screenshot());
const st = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, colorMix: f.colorMix, tone: f.tone } : null; });
console.log('end-state:', JSON.stringify(st));
await b.close();
