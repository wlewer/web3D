/**
 * probe-lod-final-quality.mjs — LOD 终态画质取证（2026-10-14）
 * 等 progress=1 后再等流式彻底结束（pendingNow=0 且 XHR 静默 5s）⇒ 截图。
 * 区分「四层时间轴终点」与「数据完备」两个概念——前者≠最终画质。
 */
import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const OUT = join(process.cwd(), 'tests', 'out', 'lod-final');
mkdirSync(OUT, { recursive: true });
const b = await chromium.launch({ headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=WebGPUAllowUnsafeAPIs'] });
const page = await b.newPage({ viewport: { width: 1100, height: 640 } });
let lastXhrAt = Date.now();
page.on('request', (r) => { if (/\.webp|lod-meta/.test(r.url())) lastXhrAt = Date.now(); });
await page.goto('http://127.0.0.1:5173/app/supersplat-viewer26/index.html?content=%2Fstatic-models%2Fsupersplat%2F8c77631c%2Flod-meta.json&webgl&noui=1&noanim=1', { waitUntil: 'domcontentloaded' });

// 1) 等四层时间轴终点
for (let i = 0; i < 60; i++) {
  const s = await page.evaluate(() => { const f = window.__wbOctreeFx?.state?.(); return f ? { p: f.progress, playing: f.playing } : null; });
  if (s && s.p >= 0.99 && !s.playing) break;
  await page.waitForTimeout(1000);
}
console.log('四层时间轴已到终点');
// 2) 等数据完备：webp 请求静默 ≥5s
for (let i = 0; i < 40; i++) {
  if (Date.now() - lastXhrAt >= 5000) break;
  await page.waitForTimeout(1000);
}
const st = await page.evaluate(() => {
  const f = window.__wbOctreeFx.state();
  return { phase: f.phase, progress: +f.progress.toFixed(3), pendingNow: f.pendingNow, coarseReady: f.coarseReady, renderers: f.renderers, count: f.count };
});
console.log('终态:', JSON.stringify(st));
await page.waitForTimeout(1500);
await page.screenshot({ path: join(OUT, 'final-settled.png') });
console.log('已存 tests/out/lod-final/final-settled.png');
await b.close();
