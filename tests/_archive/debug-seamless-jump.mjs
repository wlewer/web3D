/** debug-seamless-jump.mjs — 切图案后 progress 200ms 级采样 + console 时间线，定位谁把水位打回 1 */
import { chromium } from 'playwright';
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 900, height: 560 } });
const logs = [];
page.on('console', (m) => {
  const t = m.text();
  if (/wb:|patrol/i.test(t)) logs.push(`${(Date.now() % 100000) / 1000}s ${t.slice(0, 140)}`);
});
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&webgl&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 90; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, playing: f.playing } : null; });
  if (s && s.p >= 0.99 && !s.playing) break;
  await page.waitForTimeout(1000);
}
console.log('== 达终态，切换 ring ==');
const t0 = Date.now();
await page.evaluate(() => { window.__wbPattern.setStrategy('ring'); window.__wbPattern.rebuild(); });
for (let i = 0; i < 20; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: +f.progress.toFixed(3), playing: f.playing, running: f.phase } : null; });
  console.log(`${((Date.now() - t0) / 1000).toFixed(1)}s`, JSON.stringify(s));
  await page.waitForTimeout(200);
}
console.log('== console 尾部 ==');
console.log(logs.slice(-14).join('\n'));
await b.close();
