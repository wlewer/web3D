/**
 * probe-404-urls.mjs — 抓取 70d702d0 加载过程中所有 404 的完整 URL（2026-10-15）
 * 用户真机 Network 显示 3+ 个 meta.json 404（响应体 {"detail":"Not Found"} = FastAPI 路由级
 * 404 ⇒ 路径本身不对，而非文件缺失）。本探针记录全部 404 URL + 触发时刻（加载/移动后）。
 */
import { chromium } from 'playwright';
const b = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu'] });
const page = await b.newPage({ viewport: { width: 1200, height: 740 } });
const notFound = [];
page.on('response', (resp) => {
  if (resp.status() === 404) notFound.push({ url: resp.url().slice(0, 160), at: Date.now() - t0 });
});
const t0 = Date.now();
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F70d702d0%2Flod-meta.json&noui=1', { waitUntil: 'domcontentloaded' });
for (let i = 0; i < 60; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, count: f.count } : null; });
  if (s && s.p >= 0.99 && s.count > 0) break;
  await page.waitForTimeout(1000);
}
console.log('--- 加载期 404 ---');
console.log(notFound.map((x) => `+${x.at}ms ${x.url}`).join('\n') || '(无)');
// 模拟相机移动（触发更多瓦片请求）：绕 Y 轴转几步
notFound.length = 0;
const t1 = Date.now();
for (let step = 0; step < 6; step++) {
  await page.evaluate((s2) => {
    const app = (window.__wbDiag && window.__wbDiag.app) || null;
    if (app) { try { app.root.rotate(0, s2 * 30, 0); app.renderNextFrame = true; } catch (e) { /* ignore */ } }
  }, step);
  await page.waitForTimeout(1500);
}
console.log('--- 移动期 404 ---');
console.log(notFound.map((x) => `+${x.at}ms ${x.url}`).join('\n') || '(无)');
await b.close();
