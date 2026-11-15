/**
 * probe-walk-404.mjs — 复现真机「走近桌子时 meta.json 404」（2026-10-15）
 * wb=1 + 加载完成 + 键盘 W 走进房间 ⇒ 记录全部 404 URL 与所有 meta.json 请求时序。
 */
import { chromium } from 'playwright';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await b.newPage({ viewport: { width: 1200, height: 740 } });
const t0 = Date.now();
const notFound = [];
const metaReqs = [];
page.on('response', (resp) => {
  const u = resp.url();
  if (resp.status() === 404) notFound.push({ at: Date.now() - t0, url: u.slice(0, 170) });
  if (/meta\.json/.test(u) && resp.status() !== 404) metaReqs.push({ at: Date.now() - t0, s: resp.status(), url: u.slice(u.lastIndexOf('/', u.length - 11)) });
});
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F70d702d0%2Flod-meta.json&noui=1&wb=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 90; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, count: f.count } : null; });
  if (s && s.p >= 0.99 && s.count > 0) break;
  await page.waitForTimeout(1000);
}
console.log('--- 加载期 404 ---');
console.log(notFound.map((x) => `+${x.at} ${x.url.split('/70d702d0/')[1] || x.url}`).join('\n') || '(无)');
notFound.length = 0;
const before = metaReqs.length;
// 模拟走近：W 前进 + 两次右转 + 继续 W（复刻用户走向餐台）
await page.keyboard.down('KeyW');
await page.waitForTimeout(2500);
await page.keyboard.up('KeyW');
await page.keyboard.down('KeyD');
await page.waitForTimeout(600);
await page.keyboard.up('KeyD');
await page.keyboard.down('KeyW');
await page.waitForTimeout(2500);
await page.keyboard.up('KeyW');
await page.waitForTimeout(3000);
console.log('--- 行走期 404 ---');
console.log(notFound.map((x) => `+${x.at} ${x.url.split('/70d702d0/')[1] || x.url}`).join('\n') || '(无)');
console.log('--- 行走期新增 meta.json 请求 ---');
console.log(metaReqs.slice(before).map((x) => `+${x.at} ${x.s} ${x.url}`).join('\n') || '(无)');
await b.close();
